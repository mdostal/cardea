// Putting a caller through on Plivo with calls of our own (PANT-4151). `<Dial>` with a confirm key dropped people who
// had answered and pressed the key, and left the caller with a ring tone. Here the caller stays on their stream,
// with sound, while one phone after the other is rung on an outgoing call. Whoever presses 1 waits in a room, the
// caller's stream closes, and the redirect that follows it brings the caller into the same room.
//
// One `PutThrough` owns a caller's whole attempt, and its state changes before anything is awaited: a key, a hangup
// and the end of the minute can arrive together, and a post can arrive twice. The first change wins.
//
// What the rooms and keys of a real line do is known only from calls (docs/live-checks.yaml). So "both are in" never
// rests on the phone company's room events alone: it is taken from who was sent into the room and is still there.
import type { RingNumbers, RingStarted } from '../../../phone/ring-target.js';
import { escapeXml } from './protocol.js';

/** No new phone is rung when less than this is left of the minute. */
export const RING_WINDOW_MS = 60_000;
export const RING_LEAST_MS = 15_000;
/** Somebody who answered late still hears everything, up to here. */
export const RING_STOP_MS = 90_000;
/** A second call on a line that takes no more is refused at once; the phone before may just be ending. */
export const LINE_FULL_MS = 3000;
/** How long the end of the last phone's call is waited for before the next is rung. */
export const LEG_END_MS = 3000;
/** The caller's redirect comes at once after their stream closes; without it they are gone. */
export const JOIN_MS = 6000;
/** Both have been in the room this long: they are talking. */
export const SETTLED_MS = 4000;
/** While phones ring the caller hears a word this often. */
export const WORD_EVERY_MS = 20_000;
/** Seconds each of the two offers waits for a key; the two together last at least 20 s. */
export const KEY_SECONDS = 12;

export const HOLD_LINES = ['Still trying. Thank you for holding.', 'One more moment, please.'] as const;
/** A caller on hold who would rather not wait. Closed phrases: no model runs while phones ring. */
const ENOUGH =
  /\b(never ?mind|forget it|(take|leave) (a|my) message|stop (calling|ringing|trying)|don'?t want to (wait|hold)|(can'?t|cannot) (wait|hold))\b/i;
export const hadEnough = (said: string): boolean => ENOUGH.test(said.replaceAll('’', "'"));

/** `nobody`: the caller is still on their stream or on their way back. `joined`: two people talked, and are done. */
export type PutThroughEnd = 'nobody' | 'caller_left' | 'joined';

interface Attempt {
  targetId: string;
  state: 'ringing' | 'answered' | 'joining' | 'joined' | 'over';
  /** Settles once the phone company answered the request to ring. */
  dialling: Promise<unknown>;
  request?: string;
  number?: string;
  /** The person's call. */
  leg?: string;
  legEnded: boolean;
  /** The account had no call left to ring it with. */
  lineFull?: boolean;
  ended: Promise<void>;
  end(): void;
}

export interface PutThroughDeps {
  first: string;
  /** How long one phone rings. */
  ringSeconds: number;
  /** The next phone after these, or undefined. */
  next(tried: readonly string[]): Promise<string | undefined>;
  ring(targetId: string): Promise<RingStarted>;
  numbers: Pick<RingNumbers, 'cancel' | 'hangUp' | 'moveTo'>;
  /** The caller's call, the room's name, and the addresses the phone company posts to. */
  callId: string;
  room: string;
  ringUrl: string;
  resultUrl: string;
  /** Who calls and why, with the keys, as the person hears it. */
  offer(): string;
  say(line: string): void;
  /** Waits until the recording has ended, at most a moment. */
  beforeJoin(): Promise<void>;
  /** Closes the caller's stream; the redirect after it asks for the room. */
  closeStream(): void;
  attempted(targetId: string): void;
  result(targetId: string, reached: 'yes' | 'no'): void;
  after(ms: number, run: () => void): () => void;
  now(): number;
  log(fields: Record<string, string | number | boolean>): void;
}

export interface PutThrough {
  readonly done: Promise<PutThroughEnd>;
  /** Whether a phone with this number is being rung, or was. */
  rang(number: string): boolean;
  /** The posts about a person's call: XML to answer with, or undefined when the call is not one of these. */
  leg(post: URLSearchParams): Promise<string | undefined>;
  /** What the room says of the caller. */
  callerEvent(post: URLSearchParams): void;
  /** The caller's stream closed and they ask what is next: the room, or undefined when nobody is in it any more. */
  callerArrives(): string | undefined;
  /** The caller came out of the room: true when they had their talk, false when they should be asked for a message. */
  callerDone(gone: boolean): boolean;
  callerLeft(): void;
  /** How many calls of its own are up or ringing: each holds one of the account's (PANT-4256). */
  legs(): number;
  /** No phone was rung at all, because the account had no call left for one. */
  noLine(): boolean;
  callerSaid(text: string): void;
  /** The service stops: phones stop ringing. True when two people are talking, who go on without it. */
  stop(): boolean;
}

const HANGUP = '<Hangup/>';

export function createPutThrough(deps: PutThroughDeps): PutThrough {
  const attempts: Attempt[] = [];
  const startedAt = deps.now();
  let over: PutThroughEnd | undefined;
  let enough = false;
  let callerInRoom = false;
  let roomAt = 0;
  let settle!: (how: PutThroughEnd) => void;
  const done = new Promise<PutThroughEnd>((resolve) => {
    settle = resolve;
  });
  const cancels = new Set<() => void>();
  const after = (ms: number, run: () => void) => {
    const cancel = deps.after(ms, () => {
      cancels.delete(cancel);
      run();
    });
    cancels.add(cancel);
    return () => {
      cancels.delete(cancel);
      cancel();
    };
  };
  const pause = (ms: number) => new Promise<void>((resolve) => void after(ms, resolve));
  const current = () => attempts.at(-1);
  const taken = () => attempts.find(({ state }) => state === 'joining' || state === 'joined');

  /** Ends a person's call at the phone company, whatever it is doing. A call that is gone already is no fault. */
  const endLeg = (one: Attempt) => {
    if (one.legEnded) return;
    const quiet = () => undefined;
    if (one.leg !== undefined) void deps.numbers.hangUp(one.leg).catch(quiet);
    else if (one.request !== undefined) {
      // While it rings only the request's id is known, which is the call's id too for a request with one phone.
      void deps.numbers.cancel(one.request).catch(quiet);
      void deps.numbers.hangUp(one.request).catch(quiet);
    }
  };
  const giveUp = (one: Attempt) => {
    if (one.state === 'over') return;
    one.state = 'over';
    deps.result(one.targetId, 'no');
    endLeg(one);
  };
  const finish = (how: PutThroughEnd, leaveThemTalking = false) => {
    if (over !== undefined) return;
    over = how;
    for (const cancel of cancels) cancel();
    cancels.clear();
    for (const one of attempts) {
      if (one.state !== 'joined') giveUp(one);
      else if (!leaveThemTalking) endLeg(one);
      one.end();
    }
    settle(how);
  };

  const word = (n: number) =>
    after(WORD_EVERY_MS, () => {
      if (taken() !== undefined) return;
      deps.say(HOLD_LINES[n % HOLD_LINES.length] as string);
      word(n + 1);
    });

  async function attempt(targetId: string): Promise<void> {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const one: Attempt = { targetId, state: 'ringing', dialling: Promise.resolve(), legEnded: false, ended, end };
    attempts.push(one);
    deps.attempted(targetId);
    const dial = async () => {
      const until = deps.now() + LINE_FULL_MS;
      for (;;) {
        const asked = deps.now();
        const started = await deps.ring(targetId);
        deps.log({ step: 'rung', started: started.rang ? 'yes' : started.why, ms: deps.now() - asked });
        if (started.rang) {
          one.lineFull = false;
          one.request = started.request;
          one.number = started.number;
          return true;
        }
        one.lineFull = started.why === 'line_full';
        if (started.why !== 'line_full' || deps.now() >= until || one.state !== 'ringing') return false;
        await pause(1000);
      }
    };
    const dialling = dial();
    one.dialling = dialling;
    if (!(await dialling)) {
      one.legEnded = true;
      return giveUp(one);
    }
    // Given up while the request was on its way.
    if (one.state === 'over') return endLeg(one);
    // The phone company says when a phone stops ringing; a post that never comes does not hold the caller.
    after((deps.ringSeconds + 5) * 1000, () => {
      if (one.state !== 'ringing') return;
      giveUp(one);
      one.end();
    });
    await ended;
  }

  async function run(): Promise<void> {
    word(0);
    after(RING_STOP_MS, () => {
      if (taken() === undefined) finish('nobody');
    });
    let targetId: string | undefined = deps.first;
    while (targetId !== undefined && over === undefined) {
      await attempt(targetId);
      if (over !== undefined || enough) break;
      if (deps.now() - startedAt > RING_WINDOW_MS - RING_LEAST_MS) break;
      const next = await deps.next(attempts.map((one) => one.targetId)).catch(() => undefined);
      const last = current();
      // Two calls at once may be all the line takes: the next phone waits for the last one's end.
      if (next !== undefined && last !== undefined && !last.legEnded)
        await Promise.race([last.ended, pause(LEG_END_MS)]);
      targetId = next;
    }
    if (taken() === undefined) finish('nobody');
  }

  const room = (action?: string) =>
    `<Conference startConferenceOnEnter="true" endConferenceOnExit="true" stayAlone="true" maxMembers="2" timeLimit="14400" callbackUrl="${escapeXml(deps.ringUrl)}" callbackMethod="POST"${action === undefined ? '' : ` action="${escapeXml(action)}" method="POST"`}>${deps.room}</Conference>`;
  const spoken = (line: string) => `<Speak>${escapeXml(line)}</Speak>`;
  const ask = (lead: string) =>
    `<GetDigits action="${escapeXml(deps.ringUrl)}" method="POST" numDigits="1" timeout="${KEY_SECONDS}" retries="1">${spoken(`${lead}${deps.offer()}`)}</GetDigits>`;
  /** Twice, so that a voice asking who calls (or a phone still on its way to the ear) does not lose it. */
  const offer = () => `${ask('Hello. A call for you. ')}${ask('')}${HANGUP}`;
  const late = () => {
    if (over === 'nobody') return `${spoken('They are leaving a message now. Goodbye.')}${HANGUP}`;
    return `${spoken(over === undefined ? 'This call is not waiting any more. Goodbye.' : 'The caller has gone. Goodbye.')}${HANGUP}`;
  };

  async function join(one: Attempt) {
    await deps.beforeJoin();
    if (over !== undefined) return;
    // They hung up again before the caller had left the stream.
    if (one.state !== 'joining') return finish('nobody');
    deps.closeStream();
    after(JOIN_MS, () => {
      if (!callerInRoom) finish('caller_left');
    });
  }
  const talking = (one: Attempt) => {
    if (one.state !== 'joining') return;
    one.state = 'joined';
    deps.log({ step: 'joined', ms: deps.now() - startedAt });
    deps.result(one.targetId, 'yes');
  };
  /** The person's call ended. */
  const personGone = (one: Attempt) => {
    one.legEnded = true;
    if (one.state === 'joined' || one.state === 'joining') {
      if (one.state === 'joining') giveUp(one);
      // The room ends with them and the caller comes out by themselves. Nobody is left alone in it if it does not.
      if (!callerInRoom) return;
      const talked = one.state === 'joined';
      after(SETTLED_MS, () => void deps.numbers.moveTo(deps.callId, deps.resultUrl).catch(() => undefined));
      after(3 * SETTLED_MS, () => finish(talked ? 'joined' : 'caller_left'));
      return;
    }
    giveUp(one);
    one.end();
  };

  async function attemptOf(leg: string, request: string, to: string): Promise<Attempt | undefined> {
    const known = attempts.find((one) => one.leg === leg);
    if (known !== undefined || leg === '') return known;
    // The answer can be here before the request to ring has returned.
    const last = current();
    if (last !== undefined && last.request === undefined) await last.dialling.catch(() => undefined);
    const own = attempts.find((one) => one.request !== undefined && (one.request === request || one.request === leg));
    if (own !== undefined) return own;
    const silent = attempts.filter((one) => one.leg === undefined && one.number === to && one.state === 'ringing');
    return request === '' && silent.length === 1 ? silent[0] : undefined;
  }

  void run();
  return {
    done,
    rang: (number) => over === undefined && attempts.some((one) => one.number === number),
    async leg(post) {
      const leg = post.get('CallUUID') ?? '';
      const to = post.get('To') ?? '';
      const one = await attemptOf(
        leg,
        post.get('RequestUUID') ?? post.get('ALegRequestUUID') ?? '',
        to.startsWith('+') ? to : `+${to}`,
      );
      if (one === undefined) return undefined;
      if (one.leg === undefined && leg !== '') one.leg = leg;
      const event = post.get('Event');
      const key = post.get('Digits');
      if (post.has('ConferenceAction')) {
        deps.log({ step: 'room', who: 'person', event: roomWord(post) });
        return '';
      }
      if (event === 'Hangup' || post.has('HangupCause')) {
        deps.log({ step: 'person_ended', state: one.state });
        personGone(one);
        return '';
      }
      if (key !== null && key !== '') {
        // Which other key it was is nobody's business.
        deps.log({ step: 'key', key: key === '1' || key === '2' ? key : 'other', state: one.state });
        if (key === '1') {
          if (one.state === 'joining' || one.state === 'joined') return room();
          if (over !== undefined || enough || one.state === 'over') return late();
          one.state = 'joining';
          void join(one);
          return room();
        }
        if (one.state === 'over') return HANGUP;
        if (key === '2') {
          one.state = 'over';
          deps.result(one.targetId, 'no');
          after(LEG_END_MS, one.end);
          return `${spoken('All right.')}${HANGUP}`;
        }
        return `${ask('')}${HANGUP}`;
      }
      // What the machine detection makes of it is only written down: it takes call screeners for machines.
      if (event === 'MachineDetection' || (event === null && post.has('Machine'))) {
        deps.log({ step: 'machine', machine: post.get('Machine') === 'true' });
        return '';
      }
      if (over !== undefined || one.state === 'over') return late();
      if (one.state === 'ringing') {
        one.state = 'answered';
        deps.log({ step: 'answered', ms: deps.now() - startedAt });
      }
      return offer();
    },
    callerEvent(post) {
      deps.log({ step: 'room', who: 'caller', event: roomWord(post) });
    },
    callerArrives() {
      const one = taken();
      if (over !== undefined || one === undefined || one.legEnded) {
        finish('nobody');
        return undefined;
      }
      if (!callerInRoom) {
        callerInRoom = true;
        roomAt = deps.now();
        after(SETTLED_MS, () => talking(one));
      }
      return room(deps.resultUrl);
    },
    callerDone(gone) {
      const one = attempts.find(({ state }) => state === 'joined');
      const talked = one !== undefined || over === 'joined';
      deps.log({ step: 'caller_out', talked, ms: deps.now() - roomAt });
      if (over === undefined) finish(talked ? 'joined' : gone ? 'caller_left' : 'nobody');
      return talked;
    },
    noLine: () => attempts.length > 0 && attempts.every(({ lineFull }) => lineFull === true),
    legs: () => attempts.filter(({ legEnded }) => !legEnded).length,
    callerLeft: () => finish(taken()?.state === 'joined' ? 'joined' : 'caller_left'),
    callerSaid(text) {
      if (taken() !== undefined || over !== undefined || !hadEnough(text)) return;
      enough = true;
      deps.log({ step: 'caller_had_enough' });
      finish('nobody');
    },
    stop() {
      const talked = taken()?.state === 'joined';
      finish(talked ? 'joined' : 'caller_left', talked);
      return talked;
    },
  };
}

const roomWord = (post: URLSearchParams) => {
  const word = post.get('ConferenceAction') ?? '';
  return ['enter', 'exit', 'digits', 'record', 'floor'].includes(word) ? word : 'other';
};
