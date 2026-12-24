// Joining a meeting by its link through a hosted meeting-bot service (j3-hosted-bot-join, meetings plan
// 4.4): the meeting-join contract over the service's requests. The service hears and plays; this file
// decides nothing about the conversation and calls no host.
//
// How it knows things.
// - What is said and who comes and goes arrives as signed requests on the receptionist's public route.
// - Where its bot is does not: the service reports that to one address per account, set by hand in its
//   dashboard, which does not fit an address per receptionist. So the bot is looked at, every
//   `WAIT_POLL_MS` until it is inside and every `BEAT_MS` from then on.
// - What the receptionist says is made by its own voice, whole, and sent as a clip. The service does
//   not say when a clip was played or what a second one does to it, so a clip counts as said once it
//   has had the time to play, and the next is sent after that.
//
// No bot is left behind: a bot is asked to leave on every way out, one whose id never arrived is found
// by the meeting's own mark on it, and the service takes it out by itself after the longest stay.
import type { Secret, TtsAdapter } from '@cardea/conversation';
import { z } from 'zod';
import type {
  JoinRequest,
  JoinResult,
  LeaveReason,
  MeetingJoiner,
  MeetingJoinTarget,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../../contracts/index.js';
import { AI_ASSISTANT_SUFFIX } from '../../../contracts/meeting.js';
import type { PublicRequest, RouteHandlers } from '../../../contracts/public-routes.js';
import type { HostedBots } from './bots.js';
import { type JoinerClock, pause } from './clock.js';
import { createHearing, HEARD_EVENTS } from './hearing.js';
import { type BotService, createBotService, passing, type ServiceAnswer } from './service.js';
import { type HostedRegion, MEET_HOSTED_ID } from './settings.js';
import { CLIP_MAX_BASE64, CLIP_MAX_CHARS, clips, mp3Millis, SILENT_MP3 } from './sound.js';
import { botState, meetingEnd, notJoined } from './states.js';

/** The suffix of the service's event route. */
export const EVENTS_SUFFIX = 'events';

/** How long to wait before each further create request; their number is the number of retries. */
export const CREATE_DELAYS_MS: readonly number[] = Object.freeze([1_000, 3_000, 9_000]);
/** The longest the service may ask to wait between two of them. */
const RETRY_AFTER_MAX_MS = 15_000;
const LEAVE_DELAYS_MS: readonly number[] = Object.freeze([1_000, 3_000]);

export const WAIT_POLL_MS = 2_000;
export const BEAT_MS = 5_000;
/** So many looks in a row without an answer, and the bot is lost. */
export const MISSES_MAX = 4;

const CREATE_MS = 20_000;
const LOOK_MS = 5_000;
const LEAVE_MS = 5_000;
const CLIP_MS = 15_000;
const VOICE_MS = 30_000;

/** The service cuts a longer name. */
const NAME_MAX = 100;
/** The mark of a meeting on its bot: Cardea's own opaque id of it. */
const MARK = 'cardea_meeting';

const PLATFORMS: readonly MeetingJoinTarget['platform'][] = ['zoom', 'google_meet', 'teams', 'webex'];

const CreatedSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) });
const ListSchema = z.object({ results: z.array(CreatedSchema) });

const STOPPED: JoinResult = { state: 'refused', reason: 'not_admitted' };
const BROKEN: JoinResult = { state: 'failed', reason: 'provider_error' };
const UNREACHABLE: JoinResult = { state: 'failed', reason: 'unreachable' };

export interface MeetHostedDeps {
  region: HostedRegion;
  apiKey: Secret | undefined;
  signingSecret: Secret | undefined;
  /** The receptionist's own voice, when it has one. */
  voice: TtsAdapter | undefined;
  /** Where the service sends its events; undefined while there is no public address. */
  eventUrl(): Promise<string | undefined>;
  bots: HostedBots;
  /** The longest the receptionist stays in a meeting. */
  maxMinutes: number;
  clock: JoinerClock;
  fetchImpl?: typeof fetch | undefined;
}

export interface MeetHostedJoiner extends MeetingJoiner {
  readonly routeHandlers: RouteHandlers;
  /** Leaves every meeting it is still in. */
  dispose(): Promise<void>;
}

/** True for a voice that gives what the service plays. */
export const canSpeak = (voice: TtsAdapter | undefined): voice is TtsAdapter => voice?.formats.includes('mp3') === true;

/** The bot's name: the display name, shortened before its ending where the service would cut it. */
export function botName(displayName: string): string {
  if (displayName.length <= NAME_MAX) return displayName;
  const ending = ` ${AI_ASSISTANT_SUFFIX}`;
  if (displayName.endsWith(ending)) {
    return `${displayName.slice(0, NAME_MAX - ending.length).trimEnd()}${ending}`;
  }
  return displayName.slice(0, NAME_MAX).trimEnd();
}

/** Everything the service is told about a meeting, and nothing else. */
export function createBody(wanted: {
  link: string;
  name: string;
  meetingId: string;
  eventUrl: string;
  maxMinutes: number;
}) {
  return {
    meeting_url: wanted.link,
    bot_name: wanted.name,
    metadata: { [MARK]: wanted.meetingId },
    // A clip can only be played by a bot that was given one at the start: this one is silent.
    automatic_audio_output: { in_call_recording: { data: { kind: 'mp3', b64_data: SILENT_MP3 } } },
    // If Cardea is gone by then, the service takes its bot out.
    automatic_leave: { in_call_recording_timeout: (wanted.maxMinutes + 1) * 60 },
    recording_config: {
      // The service keeps nothing. It offers one transcription for that, which knows English only.
      retention: null,
      video_mixed_mp4: null,
      transcript: { provider: { recallai_streaming: { mode: 'prioritize_low_latency', language_code: 'en' } } },
      realtime_endpoints: [{ type: 'webhook', url: wanted.eventUrl, events: [...HEARD_EVENTS] }],
    },
  };
}

export function createMeetHostedJoiner(deps: MeetHostedDeps): MeetHostedJoiner {
  const { clock, bots, voice, apiKey, signingSecret } = deps;
  const { region, fetchImpl } = deps;
  const service: BotService | undefined = apiKey && createBotService({ region, apiKey, clock, fetchImpl });
  /** The meetings with a bot, each with how it is left. */
  const open = new Map<string, () => Promise<void>>();
  const never = new AbortController().signal;

  const look = async (with_: BotService, botId: string) => {
    const answer = await with_.ask({ method: 'GET', path: `/bot/${botId}/`, timeoutMs: LOOK_MS });
    return answer.kind === 'ok' ? botState(answer.data) : undefined;
  };

  /** Asks one bot to leave until it is out, a bounded number of times. */
  async function remove(with_: BotService, botId: string): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      const answer = await with_.ask({ method: 'POST', path: `/bot/${botId}/leave_call/`, timeoutMs: LEAVE_MS });
      const delay = LEAVE_DELAYS_MS[tries];
      if (answer.kind === 'ok' || delay === undefined) return;
      // It refuses for a bot that is out already, and for one that is still on its way.
      if ((await look(with_, botId))?.at === 'over') return;
      await pause(clock, delay, never);
    }
  }

  /** Removes the bots that carry this meeting's mark, whoever made them; `known` is dealt with already. */
  async function sweep(with_: BotService, meetingId: string, known?: string): Promise<void> {
    const path = `/bot/?metadata__${MARK}=${encodeURIComponent(meetingId)}`;
    const answer = await with_.ask({ method: 'GET', path, timeoutMs: LEAVE_MS });
    const found = answer.kind === 'ok' ? ListSchema.safeParse(answer.data) : undefined;
    if (found?.success !== true) return;
    await Promise.all(found.data.results.filter(({ id }) => id !== known).map(({ id }) => remove(with_, id)));
  }

  /** Asks for a bot. `unsure`: a request without an answer may have made one that is not known here. */
  async function create(
    with_: BotService,
    meetingId: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<{ botId?: string; unsure: boolean; last?: ServiceAnswer }> {
    let unsure = false;
    for (let tries = 0; ; tries += 1) {
      const answer = await with_.ask({
        method: 'POST',
        path: '/bot/',
        body,
        headers: { 'idempotency-key': meetingId },
        timeoutMs: CREATE_MS,
      });
      if (answer.kind === 'ok') {
        const created = CreatedSchema.safeParse(answer.data);
        return created.success ? { botId: created.data.id, unsure } : { unsure: true, last: answer };
      }
      unsure ||=
        answer.kind === 'silent' || (answer.kind === 'refused' && answer.status >= 500 && answer.status !== 507);
      const delay = CREATE_DELAYS_MS[tries];
      if (!passing(answer) || delay === undefined || signal.aborted) return { unsure, last: answer };
      const asked = answer.kind === 'refused' ? (answer.retryAfterMs ?? 0) : 0;
      await pause(clock, Math.max(delay, Math.min(asked, RETRY_AFTER_MAX_MS)), signal);
      if (signal.aborted) return { unsure, last: answer };
    }
  }

  /** The receptionist's mouth in one meeting. */
  function mouth(with_: BotService, speaker: TtsAdapter, botId: string, left: AbortSignal) {
    const path = `/bot/${botId}/output_audio/`;
    let speaking: AbortController | undefined;
    let quiet: Promise<unknown> = Promise.resolve();
    left.addEventListener('abort', () => speaking?.abort(), { once: true });
    return {
      async speak(text: string): Promise<void> {
        const mine = new AbortController();
        speaking = mine;
        if (left.aborted) return;
        const done = () => mine.signal.aborted || left.aborted;
        try {
          for (const piece of clips(text, Math.min(CLIP_MAX_CHARS, speaker.maxChars))) {
            const wanted = { text: piece, format: 'mp3' as const, timeoutMs: VOICE_MS, signal: mine.signal };
            const spoken = await speaker.speak(wanted).catch((error: unknown) => {
              if (done()) return undefined;
              throw error;
            });
            await quiet;
            if (spoken === undefined || done()) return;
            const b64 = Buffer.from(spoken.audio).toString('base64');
            if (b64.length > CLIP_MAX_BASE64) throw new Error('a line is too long for the meeting bot');
            // Sent once: a clip that may have arrived is not said a second time.
            const sent = await with_.ask({
              method: 'POST',
              path,
              body: { kind: 'mp3', b64_data: b64 },
              timeoutMs: CLIP_MS,
            });
            if (sent.kind !== 'ok' && !done()) throw new Error('the meeting bot could not say a line');
            // Interrupted while it was on its way: it would be heard after all.
            if (mine.signal.aborted && !left.aborted) return stop();
            await pause(clock, mp3Millis(spoken.audio), mine.signal);
            if (mine.signal.aborted && !left.aborted) return stop();
          }
        } finally {
          if (speaking === mine) speaking = undefined;
        }
      },
      interrupt: () => speaking?.abort(),
    };
    /** Ends what is playing. The next line waits for it, so that it is not the one that is ended. */
    function stop(): void {
      quiet = with_.ask({ method: 'DELETE', path, timeoutMs: CLIP_MS });
    }
  }

  const canJoin = (target: MeetingJoinTarget) =>
    target.link !== undefined &&
    PLATFORMS.includes(target.platform) &&
    service !== undefined &&
    signingSecret !== undefined &&
    canSpeak(voice);

  async function join({ meetingId, target, signal, onWaiting }: JoinRequest): Promise<JoinResult> {
    if (service === undefined || !canSpeak(voice) || target.link === undefined || !canJoin(target)) {
      return { state: 'failed', reason: 'bad_target' };
    }
    if (signal.aborted) return STOPPED;
    const eventUrl = await deps.eventUrl().catch(() => undefined);
    if (eventUrl === undefined) return UNREACHABLE;
    if (signal.aborted) return STOPPED;

    const name = botName(target.displayName);
    const left = new AbortController();
    const utter: ((utterance: MeetingUtterance) => void)[] = [];
    const states: ((signal: MeetingStateSignal) => void)[] = [];
    // Somebody may speak before the runner listens.
    const early: MeetingUtterance[] = [];
    let alone = false;
    let others: number | undefined;
    const counters: ((others: number) => void)[] = [];
    const signalState = (state: MeetingStateSignal) => {
      alone = state === 'alone';
      for (const cb of [...states]) cb(state);
    };
    const hearing = createHearing({
      ownName: name,
      clock,
      heard(utterance) {
        if (utter.length === 0) early.push(utterance);
        for (const cb of [...utter]) cb(utterance);
      },
      state: signalState,
      people(count) {
        others = count;
        for (const cb of [...counters]) cb(count);
      },
    });

    const { link } = target;
    const creating = create(
      service,
      meetingId,
      createBody({ link, name, meetingId, eventUrl, maxMinutes: deps.maxMinutes }),
      signal,
    );
    let forget: () => void = () => {};
    let leaving: Promise<void> | undefined;
    const leave = () => {
      leaving ??= (async () => {
        left.abort();
        hearing.stop();
        // A request under way is waited for: only its answer says which bot to remove.
        const { botId, unsure } = await creating;
        forget();
        if (botId !== undefined) await remove(service, botId);
        if (unsure) await sweep(service, meetingId, botId);
        open.delete(meetingId);
      })();
      return leaving;
    };
    open.set(meetingId, leave);
    /** Not in the meeting: the bot is not kept. `leave` waits for it. */
    const out = (result: JoinResult): JoinResult => {
      void leave();
      return result;
    };

    const stop = AbortSignal.any([signal, left.signal]);
    const stopped = new Promise<undefined>((resolve) => {
      stop.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    const made = await Promise.race([creating, stopped]);
    if (made === undefined || stop.aborted) return out(STOPPED);
    const { botId, last } = made;
    if (botId === undefined) return out(last?.kind === 'unreachable' ? UNREACHABLE : BROKEN);
    forget = bots.add(botId, (event) => {
      if (!left.signal.aborted) hearing.take(event);
    });

    let waiting = false;
    for (let misses = 0; ; ) {
      const state = await Promise.race([look(service, botId), stopped]);
      if (stop.aborted) return out(STOPPED);
      misses = state === undefined ? misses + 1 : 0;
      if (misses >= MISSES_MAX) return out(BROKEN);
      if (state?.at === 'over') return out(notJoined(state.sub));
      if (state?.at === 'unheard') return out(STOPPED);
      if (state?.at === 'inside') break;
      if (state?.at === 'waiting' && !waiting) {
        waiting = true;
        onWaiting();
      }
      await pause(clock, WAIT_POLL_MS, stop);
    }

    let over = false;
    const end = (state: 'removed' | 'ended' | 'lost') => {
      if (over || left.signal.aborted) return;
      over = true;
      talk.interrupt();
      signalState(state);
    };
    const talk = mouth(service, voice, botId, left.signal);
    void (async () => {
      for (let misses = 0; !over; ) {
        await pause(clock, BEAT_MS, left.signal);
        if (left.signal.aborted) return;
        const state = await look(service, botId);
        misses = state === undefined ? misses + 1 : 0;
        if (misses >= MISSES_MAX) end('lost');
        if (state?.at === 'over') end(meetingEnd(state));
      }
    })();

    const media: TextMeetingMedia = {
      kind: 'text',
      guests: hearing.guests,
      onUtterance(cb) {
        utter.push(cb);
        for (const utterance of early.splice(0)) cb(utterance);
      },
      onState(cb) {
        states.push(cb);
        if (alone) queueMicrotask(() => !over && alone && cb('alone'));
      },
      onRoster(cb) {
        const report = () => {
          const names = hearing.names();
          cb(names, names.length === hearing.guests());
        };
        counters.push(report);
        report();
      },
      onPeople(cb) {
        counters.push(cb);
        if (others !== undefined) cb(others);
      },
      speak: async (text) => (over ? undefined : talk.speak(text)),
      interrupt: talk.interrupt,
      close: leave,
    };
    return { state: 'joined', media };
  }

  return {
    abilities: Object.freeze({ can_wait: true, labels_speakers: true, reports_participants: true }),
    canJoin,
    join,
    async leave(meetingId: string, reason: LeaveReason) {
      const leaveIt = open.get(meetingId);
      if (leaveIt !== undefined) return leaveIt();
      // A service that stopped without warning left this one; its bot may still be there.
      if (reason === 'lost' && service !== undefined) await sweep(service, meetingId);
    },
    routeHandlers: {
      http: {
        [EVENTS_SUFFIX]: async (req: PublicRequest) =>
          signingSecret === undefined ? { status: 401 } : bots.receive(req, signingSecret, clock.now()),
      },
    },
    async dispose() {
      await Promise.all([...open.values()].map((leaveIt) => leaveIt()));
    },
  };
}

/** Said by the parts of a channel this one does not have. */
export const ONLY_MEETINGS = `${MEET_HOSTED_ID} joins meetings; it takes no calls`;
