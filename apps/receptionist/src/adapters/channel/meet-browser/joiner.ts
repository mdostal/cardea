// Joining a meeting by its link through the browser bot (j3-browser-join, meetings plan 4.4): the
// meeting-join contract over the bot's tools. The bot hears and speaks; this file decides nothing about
// the conversation and calls no host.
//
// How it knows things.
// - The bot answers "joined" as soon as it has knocked. Whether the receptionist is inside shows in the
//   list of people, which exists only there: until it can be read, the receptionist waits.
// - That list is read for its length. Names in it are never kept. The bot's chat tools are never called.
// - Every BEAT_MS the transcript is read, which also says that the bot is alive. Two looks in a row
//   without an answer, each given BEAT_MS, and the meeting is `lost`: within LOST_WITHIN_MS. Nothing
//   reconnects; leaving is tried once.
import type {
  JoinRequest,
  JoinResult,
  MeetingJoiner,
  MeetingJoinTarget,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../../contracts/index.js';
import { type BotConnection, BotGoneError, connectBot, type OpenWire } from './client.js';
import type { googleMeet } from './google-meet.js';
import { MEET_BROWSER_ID } from './settings.js';
import { createEchoGuard, createTranscriptReader } from './speech.js';
import { knownResult } from './states.js';

/** The bot's tools this adapter calls, and no others. */
export const BOT_TOOLS = Object.freeze({
  join: 'join_meeting',
  leave: 'leave_meeting',
  speak: 'speak_text',
  people: 'get_participants',
} as const);

export const BEAT_MS = 5_000;
/** The longest a dead bot goes unnoticed: a pause and a look, twice. */
export const LOST_WITHIN_MS = 4 * BEAT_MS;
/** The people in the meeting are counted at every third beat. */
const PEOPLE_EVERY = 3;
/** So many counts in a row that fail, and the receptionist is no longer in the meeting. */
const GONE_AFTER = 3;
/** How often it looks whether it was let in. */
export const WAIT_POLL_MS = 3_000;
/** Opening a browser takes the bot a few seconds. */
const CONNECT_MS = 45_000;
const JOIN_MS = 120_000;
const PEOPLE_MS = 10_000;
const SPEAK_MS = 180_000;
const LEAVE_MS = 5_000;

const PLATFORMS: readonly MeetingJoinTarget['platform'][] = ['zoom', 'google_meet', 'teams'];

export interface JoinerClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface MeetBrowserDeps {
  botUrl: string;
  clock: JoinerClock;
  openWire?: OpenWire;
  meet?: ReturnType<typeof googleMeet>;
}

/** What a join settles with when Cardea itself stopped it. */
const STOPPED: JoinResult = { state: 'refused', reason: 'not_admitted' };
const BROKEN: JoinResult = { state: 'failed', reason: 'provider_error' };

/** How many are in the meeting, the receptionist among them; undefined when the answer does not say. */
function headcount(value: unknown): number | undefined {
  const list = (value as { result?: unknown } | undefined)?.result;
  return Array.isArray(list) && list.length > 0 ? list.length : undefined;
}

export interface MeetBrowserJoiner extends MeetingJoiner {
  /** Leaves every meeting it is still in. */
  dispose(): Promise<void>;
}

export function createMeetBrowserJoiner(deps: MeetBrowserDeps): MeetBrowserJoiner {
  const { clock } = deps;
  /** The meetings with an open connection, each with how it is left. */
  const open = new Map<string, () => Promise<void>>();

  const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clock.clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = clock.setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    });

  /** What the receptionist has in a meeting it is in. */
  function inside(bot: BotConnection, ownName: string, people: number | undefined, left: AbortSignal) {
    const echo = createEchoGuard(clock.now);
    const reader = createTranscriptReader({ ownName, isEcho: echo.isEcho });
    const utter: ((utterance: MeetingUtterance) => void)[] = [];
    const states: ((signal: MeetingStateSignal) => void)[] = [];
    const counters: ((others: number) => void)[] = [];
    let count = people;
    let over = false;
    let misses = 0;
    let absent = 0;
    let beats = 0;
    let speaking: AbortController | undefined;
    let timer: unknown;
    let reading: Promise<unknown> = Promise.resolve();

    const signal = (state: MeetingStateSignal) => {
      for (const cb of [...states]) cb(state);
    };
    const stop = () => {
      over = true;
      clock.clearTimeout(timer);
      speaking?.abort();
    };
    left.addEventListener('abort', stop, { once: true });
    const end = (state: 'ended' | 'lost') => {
      if (over) return;
      stop();
      signal(state);
    };

    /** Reads the transcript, one read at a time. False when the bot did not answer. */
    const listen = (settled: boolean): Promise<boolean> => {
      const read = reading.then(async () => {
        if (over) return true;
        try {
          const transcript = await bot.transcript({ timeoutMs: BEAT_MS, signal: left });
          if (over) return true;
          misses = 0;
          for (const utterance of reader.take(transcript, settled)) for (const cb of [...utter]) cb(utterance);
          return true;
        } catch {
          return false;
        }
      });
      reading = read;
      return read;
    };

    const countPeople = async () => {
      const answer = await bot
        .call(BOT_TOOLS.people, {}, { timeoutMs: PEOPLE_MS, signal: left })
        .catch(() => undefined);
      // No answer at all is for the next look at the transcript to judge.
      if (answer === undefined || over) return;
      if (!answer.ok) {
        absent += 1;
        if (absent >= GONE_AFTER) end('ended');
        return;
      }
      absent = 0;
      const now = headcount(answer.value);
      if (now === undefined) return;
      const before = count;
      count = now;
      if (before !== undefined && now > before) signal('participant_joined');
      if (now === 1 && before !== 1) signal('alone');
      if (now !== before && !over) for (const cb of [...counters]) cb(Math.max(0, now - 1));
    };

    /** One look at the bot. Two in a row without an answer and the meeting is lost. */
    const look = async () => {
      if (await listen(false)) return;
      if (over) return;
      misses += 1;
      if (misses >= 2) end('lost');
    };
    const beat = () => {
      timer = clock.setTimeout(async () => {
        await look();
        beats += 1;
        if (!over && beats % PEOPLE_EVERY === 0) await countPeople();
        if (!over) beat();
      }, BEAT_MS);
    };

    bot.onTranscript(() => void listen(true));
    beat();

    const media: Omit<TextMeetingMedia, 'close'> = {
      kind: 'text',
      guests: () => (count === undefined ? undefined : count - 1),
      onUtterance: (cb) => void utter.push(cb),
      onState(cb) {
        states.push(cb);
        // Nobody else was there when it came in: said once somebody listens.
        if (count === 1) queueMicrotask(() => !over && count === 1 && cb('alone'));
      },
      onPeople(cb) {
        counters.push(cb);
        if (count !== undefined) cb(Math.max(0, count - 1));
      },
      async speak(text) {
        if (over) return;
        const mine = new AbortController();
        speaking = mine;
        const stopped = echo.begin(text);
        try {
          const answer = await bot.call(BOT_TOOLS.speak, { text }, { timeoutMs: SPEAK_MS, signal: mine.signal });
          if (!answer.ok) throw new Error('the meeting bot could not say a line');
        } catch (error) {
          if (mine.signal.aborted || over) return;
          // The line was lost with the bot, or only the line was: two looks tell which.
          while (error instanceof BotGoneError && !over && !(await listen(false))) {
            misses += 1;
            if (misses >= 2) end('lost');
          }
          if (!over) throw error;
        } finally {
          stopped();
          if (speaking === mine) speaking = undefined;
        }
      },
      interrupt: () => speaking?.abort(),
    };
    return media;
  }

  /** Waits until the list of people can be read, saying once that it waits. */
  async function admitted(
    bot: BotConnection,
    signal: AbortSignal,
    onWaiting: () => void,
  ): Promise<JoinResult | { people: number | undefined }> {
    let waiting = false;
    let misses = 0;
    while (!signal.aborted) {
      const answer = await bot.call(BOT_TOOLS.people, {}, { timeoutMs: PEOPLE_MS, signal }).catch(() => undefined);
      if (signal.aborted) break;
      if (answer?.ok === true) return { people: headcount(answer.value) };
      if (answer === undefined) {
        misses += 1;
        if (misses >= 2) return BROKEN;
      } else {
        misses = 0;
        const said = knownResult(answer.text);
        if (said !== undefined) return said;
        if (!waiting) {
          waiting = true;
          onWaiting();
        }
      }
      await pause(WAIT_POLL_MS, signal);
    }
    return STOPPED;
  }

  const canJoin = (target: MeetingJoinTarget) => target.link !== undefined && PLATFORMS.includes(target.platform);

  async function join(request: JoinRequest): Promise<JoinResult> {
    const { meetingId, target, signal, onWaiting } = request;
    if (!canJoin(target)) return { state: 'failed', reason: 'bad_target' };
    if (signal.aborted) return STOPPED;
    if (target.platform === 'google_meet') {
      if (!deps.meet) return { state: 'failed', reason: 'unreachable' };
      return deps.meet.enter(request);
    }
    let bot: BotConnection;
    try {
      const { botUrl, openWire } = deps;
      const wanted = { botUrl, displayName: target.displayName, ...(openWire === undefined ? {} : { openWire }) };
      bot = await connectBot(wanted, { timeoutMs: CONNECT_MS, signal });
    } catch {
      return signal.aborted ? STOPPED : { state: 'failed', reason: 'unreachable' };
    }
    const left = new AbortController();
    let leaving: Promise<void> | undefined;
    const leave = () => {
      leaving ??= (async () => {
        left.abort();
        await bot.call(BOT_TOOLS.leave, {}, { timeoutMs: LEAVE_MS }).catch(() => {});
        await bot.close();
        open.delete(meetingId);
      })();
      return leaving;
    };
    open.set(meetingId, leave);
    /** Not in the meeting: the browser is not kept. `leave` waits for it. */
    const out = (result: JoinResult): JoinResult => {
      void leave();
      return result;
    };

    try {
      const wanted = { meeting_url: target.link, participant_name: target.displayName };
      const answer = await bot.call(BOT_TOOLS.join, wanted, { timeoutMs: JOIN_MS, signal });
      if (!answer.ok) return out(knownResult(answer.text) ?? BROKEN);
      const state = await admitted(bot, signal, onWaiting);
      if (!('people' in state)) return out(state);
      const media = inside(bot, target.displayName, state.people, left.signal);
      return { state: 'joined', media: { ...media, close: leave } };
    } catch {
      return out(signal.aborted ? STOPPED : BROKEN);
    }
  }

  return {
    abilities: Object.freeze({ can_wait: true, labels_speakers: true, reports_participants: true }),
    canJoin,
    join,
    // The separate bot for Zoom and Teams hands over words and no sound.
    sound: {
      possible: (target) => target.platform === 'google_meet' && target.link !== undefined && deps.meet !== undefined,
      async open(meetingId, heard) {
        if (!deps.meet) throw new Error('This meeting hands over no sound');
        return deps.meet.sound(meetingId, heard);
      },
    },
    async leave(meetingId, reason) {
      await Promise.all([open.get(meetingId)?.(), deps.meet?.leave(meetingId, reason)]);
    },
    async dispose() {
      await Promise.all([deps.meet?.dispose(), ...[...open.values()].map((leave) => leave())]);
    },
  };
}

/** Said by the parts of a channel this one does not have. */
export const ONLY_MEETINGS = `${MEET_BROWSER_ID} joins meetings; it takes no calls`;
