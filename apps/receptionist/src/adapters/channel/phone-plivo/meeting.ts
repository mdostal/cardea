// Joining a meeting by its phone number over a Plivo line (PANT-4256). The leg table, the wait until the bridge has let
// the receptionist in and the joiner itself are shared with Twilio (../phone-meeting/legs.ts); this file answers
// Plivo's posts about the call and opens the stream.
//
//   meeting  the bridge answered: the digits as tones, then the stream, then the end of the call
//   meeting  the call is over, or was never answered (`hangup_url`, the same address)
//   media    the stream: the settle gate, then the conversation the runner hands over
//
// - Every post is signed, comes from the receptionist's own number and names a call of this table by its id. Plivo's
//   signed form takes no query, so there is no leg id in the address. Anything else gets a plain end of the call.
// - The stream opens only with the ticket the answer carried.
// - Once the bridge is through its questions, what it asks for again is pressed on the stream (`sendDTMF`). That it is
//   heard there, and that the tones before the stream are, was read in Plivo's documentation and not tried.
import { randomBytes } from 'node:crypto';
import type { JoinRequest, MeetingJoiner, MeetingSound, PublicSocket } from '../../../contracts/index.js';
import { createCarrierSpeechRuntime } from '../../voice-runtime/carrier-speech/runtime.js';
import { createLegTable, type Leg, type PhoneMeetingConfig, STEP_WINDOW_MS } from '../phone-meeting/legs.js';
import { isBridgeSpeech } from '../phone-meeting/phrases.js';
import { bridgeTones, tonesMs } from '../phone-meeting/tones.js';
import type { CallOwners } from '../phone-twilio/owners.js';
import type { PlivoWiring } from './adapter.js';
import { mediaBridge, type Speech } from './media.js';
import { createPlivoMeetingDialer, type MeetingNumbers } from './meeting-dial.js';
import { escapeXml } from './protocol.js';
import { createSoundTap, type SoundTap } from './sound-tap.js';

/** The path suffix a join adds. */
export const PLIVO_MEETING_ROUTE = 'meeting';
/** Fewer words than this said over a line of the receptionist's are no reason to stop: a cough, a "yes". */
const WORDS_TO_CUT_IN = 3;
/** A dropped line is dialled again this often, while the meeting should still run. */
export const REDIALS = 3;

/** How long a join waits for a call of the account to come free, and how often it looks. */
const LINE_WAIT_MS = 120_000;
const LINE_LOOK_MS = 10_000;

/** Whether a call to a meeting may take one of the account's calls now (src/phone/account-calls.ts). */
export type LineFree = (lastCall: boolean) => Promise<boolean>;

export interface PlivoMeetingConfig extends PhoneMeetingConfig {
  numbers(): Promise<MeetingNumbers | undefined>;
  lineFree: LineFree;
}

interface PlivoMeetingsDeps {
  config: PlivoMeetingConfig | undefined;
  ownNumber: string | undefined;
  wiring: Pick<PlivoWiring, 'clock' | 'timers' | 'log' | 'reports'>;
  /** Who hears and speaks, or undefined when the receptionist has nobody for one of the two. */
  speech(): Promise<Speech | undefined>;
  addresses(): Promise<{ hook: string; stream: string } | undefined>;
  refusing(): boolean;
  changed(): void;
  claim(key: string): void;
  release(key: string): void;
}

export interface PlivoMeetings {
  readonly joiner: MeetingJoiner;
  /** Answers one signed post about a call from the receptionist's own number. */
  post(params: URLSearchParams): Promise<string>;
  /** Takes a stream whose first frame named a call of this table. False when it is none. */
  take(socket: PublicSocket, callId: string, streamId: string, carries: (ticket: string) => boolean): boolean;
  active(): number;
  settled(): Promise<void>;
  stop(): Promise<void>;
}

const digitsOf = (value: string | null): string => (value ?? '').replace(/^\+/, '');

export function createPlivoMeetings(deps: PlivoMeetingsDeps): PlivoMeetings {
  const { config, wiring } = deps;
  const { clock, timers } = wiring;
  const warn = (error: unknown, message: string) => wiring.log?.warn({ err: error }, message);
  const dialer = config === undefined ? undefined : createPlivoMeetingDialer(config.numbers);
  /** What this file keeps about a leg besides the table's own: its voice, its ticket, its sound, its ids. */
  const own = new Map<string, { speech: Speech; ticket: string; tap: SoundTap; ids: Set<string> }>();
  /** The voice of a join that is about to be placed, by meeting. */
  const voices = new Map<string, Speech>();

  /** A caller may just be ending: it looks again for a while, and stops when nobody wants the meeting any more. */
  const lineCameFree = async (req: JoinRequest): Promise<boolean> => {
    if (config === undefined) return false;
    const until = clock.now() + Math.min(LINE_WAIT_MS, (config.admitWaitSeconds * 1000) / 2);
    for (;;) {
      if (await config.lineFree(req.lastCall === true)) return true;
      if (req.signal.aborted || clock.now() + LINE_LOOK_MS > until) return false;
      await new Promise<void>((resolve) => {
        const timer = timers.setInterval(() => {
          timers.clearInterval(timer);
          resolve();
        }, LINE_LOOK_MS);
      });
    }
  };

  const table = createLegTable({
    config,
    dialer,
    ownNumber: deps.ownNumber,
    // Always the carrier-speech session, whatever runtime answers callers: in a meeting it hears by its own listener
    // and speaks in its own voice, so the bridge's prompts can be told from people before a model hears them.
    runtime: createCarrierSpeechRuntime({ clock, timers }),
    clock,
    timers,
    async addresses() {
      const found = await deps.addresses();
      return found && { answerUrl: found.hook, statusUrl: found.hook };
    },
    async held(req: JoinRequest) {
      const speech = await deps.speech().catch(() => undefined);
      if (speech === undefined) return 'provider_error';
      if (!(await lineCameFree(req))) return 'no_line_free';
      voices.set(req.meetingId, speech);
      return undefined;
    },
    lineGone: 'lost',
    endsWithStream: true,
    forwards: false,
    refusing: deps.refusing,
    changed: deps.changed,
    // Ids are claimed below: a call is known by the request's id first and by its own once it is answered.
    claim() {},
    unclaim(key) {
      const mine = own.get(key);
      if (mine === undefined) return;
      own.delete(key);
      mine.tap.close();
      for (const id of mine.ids) deps.release(id);
    },
    ended() {},
    warn,
    ...(wiring.reports === undefined ? {} : { reports: wiring.reports }),
  });

  const mineOf = (leg: Leg) => {
    let mine = own.get(leg.id);
    if (mine === undefined) {
      const speech = voices.get(leg.meetingId);
      voices.delete(leg.meetingId);
      if (speech === undefined) return undefined;
      mine = {
        speech,
        ticket: randomBytes(24).toString('hex'),
        tap: createSoundTap({ now: () => clock.now(), timers }),
        ids: new Set(),
      };
      own.set(leg.id, mine);
    }
    return mine;
  };
  const named = (leg: Leg, id: string) => {
    if (id === '') return;
    mineOf(leg)?.ids.add(id);
    deps.claim(id);
  };

  /** The leg a post is about. The answer can be here before the request to call has returned. */
  const legOf = async (call: string, request: string, to: string): Promise<Leg | undefined> => {
    const find = () =>
      [...table.legs.values()].find(
        ({ id, callId }) =>
          (callId !== undefined && (callId === call || callId === request)) || own.get(id)?.ids.has(call) === true,
      );
    const known = find();
    if (known !== undefined) return known;
    const placing = [...table.legs.values()].filter(
      ({ phase, callId, target }) =>
        phase === 'calling' && callId === undefined && digitsOf(target.dialIn?.e164 ?? '') === to,
    );
    await Promise.all(placing.map(({ placed }) => placed));
    // Without an id of the request in the post, the only call to that number which nobody has answered for yet.
    const waiting = placing.filter(({ phase }) => phase === 'calling');
    return find() ?? (request === '' && waiting.length === 1 ? waiting[0] : undefined);
  };

  const answered = async (leg: Leg): Promise<string> => {
    // The same post twice gets the same answer.
    if (leg.phase !== 'calling') return leg.phase === 'digits' ? (leg.replay?.body ?? '<Hangup/>') : '<Hangup/>';
    const mine = mineOf(leg);
    const tones = bridgeTones(leg.target.dialIn?.digits ?? '');
    leg.phase = 'digits';
    table.within(leg, tonesMs(tones) + STEP_WINDOW_MS);
    const addresses = await deps.addresses();
    if (mine === undefined || addresses === undefined || (leg.phase as string) !== 'digits') return '<Hangup/>';
    // No tone at all is a wait: the tag has nothing to send.
    const enter = /[\d*#]/.test(tones) ? `<DTMF async="false">${escapeXml(tones)}</DTMF>` : '<Wait length="1"/>';
    const body =
      `${enter}<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" ` +
      `extraHeaders="ticket=${mine.ticket}">${escapeXml(addresses.stream)}</Stream><Hangup/>`;
    leg.replay = { step: 'answer', body };
    return body;
  };

  const sound: MeetingSound = {
    possible: () => true,
    async open(meetingId, heard) {
      const leg = table.byMeeting(meetingId);
      const mine = leg === undefined ? undefined : own.get(leg.id);
      if (mine === undefined) throw new Error('there is no call to this meeting to record');
      return mine.tap.open(heard);
    },
  };

  const { joiner } = table;
  return {
    joiner: {
      ...joiner,
      canJoin: (target) => config !== undefined && joiner.canJoin(target),
      async join(req) {
        try {
          return await joiner.join({
            ...req,
            onCall: (callId) => {
              const leg = table.byMeeting(req.meetingId);
              if (leg !== undefined) named(leg, callId);
              req.onCall?.(callId);
            },
          });
        } finally {
          voices.delete(req.meetingId);
        }
      },
      sound,
      // As long as the bridge makes anybody wait, and its phone rings: this is not the short way back of a browser.
      rejoins: { times: REDIALS, waitSeconds: (config?.admitWaitSeconds ?? 0) + (config?.settleSeconds ?? 0) + 60 },
      endCall: async (callId) => {
        await dialer?.hangUp(callId);
      },
    },
    async post(params) {
      const call = params.get('CallUUID') ?? '';
      const request = params.get('RequestUUID') ?? params.get('ALegRequestUUID') ?? '';
      const leg = await legOf(call, request, digitsOf(params.get('To')));
      if (params.get('Event') === 'Hangup' || params.has('HangupCause')) {
        if (leg !== undefined)
          void table.finish(leg, {
            hangUp: false,
            ...(leg.phase === 'closing' && !leg.broke ? {} : { signal: table.lineWent(leg) }),
          });
        return '';
      }
      if (leg === undefined) return '<Hangup/>';
      if (/^[-a-f\d]{32,36}$/i.test(call) && leg.callId !== call) {
        table.known(leg, call);
        named(leg, call);
      }
      return answered(leg);
    },
    take(socket, callId, streamId, carries) {
      const leg = [...table.legs.values()].find((one) => one.callId === callId);
      const mine = leg === undefined ? undefined : own.get(leg.id);
      if (leg === undefined || mine === undefined) return false;
      if (leg.phase !== 'digits' || !carries(mine.ticket)) {
        socket.close(1008);
        return true;
      }
      const bridge = mediaBridge(
        socket,
        streamId,
        callId,
        mine.speech,
        (words) => words.trim().split(/\s+/).length >= WORDS_TO_CUT_IN && !isBridgeSpeech(leg.target.platform, words),
        () => wiring.log?.warn({}, 'the speech service of a meeting on the phone failed'),
        (took) => wiring.log?.info?.({ ...took }, 'Plivo reply timing'),
        () => false,
        mine.tap,
      );
      const { relay } = bridge;
      table.open(
        leg,
        relay,
        JSON.stringify({ type: 'setup', sessionId: streamId, callSid: callId }),
        (cb) => relay.onMessage(cb),
        { press: bridge.press, say: bridge.say, whole: bridge.sayWhole },
      );
      socket.onMessage(bridge.frame);
      return true;
    },
    active: table.active,
    settled: table.settled,
    stop: table.stop,
  };
}

/** The part of the owners' table a join needs. */
export type MeetingOwners = Pick<CallOwners, 'claim' | 'release' | 'of'>;
