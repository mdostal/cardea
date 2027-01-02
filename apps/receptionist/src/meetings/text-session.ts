// The shared conversation loop of every text joiner (j3-meeting-join-contract, plan section 4.1): a
// joiner whose service transcribes and speaks (browser join, hosted bot) hands the runner a media of
// kind `text`, and this loop runs the conversation over it. One loop, so the turn queue, the silence
// tick, interruption, the closing line, the runtime id and the operator's output behave the same on
// every text joiner.
//
// Rules:
// - The opening line (the runner's fixed announcement) is spoken first. Nothing heard before it has
//   been spoken is a turn, and no model is called for it.
// - Utterances become turns one at a time, in the order they were heard.
// - An utterance heard while the receptionist speaks interrupts that speech.
// - What the meeting's chat holds is dropped here: not a turn, not kept, not answered.
// - A speaker label is the platform's text: it is never put into a turn, a log or an event here. The
//   conversation is told it beside the turn, for the operator's transcript (`noteSpeaker`).
// - Lines are spoken one after another. A line that must be heard whole is not interrupted.
// - A forward ends the first conversation but not the meeting: the operator is asked to come, and while
//   the meeting waits what is said is still read for "stop recording" and "leave". If nobody comes, a
//   second conversation on the same media takes a message.
// - The conversation is finished once, however many ways it is ended at the same time.
import type { ContactRef, Turn } from '@cardea/conversation';
import type { CallOutcome, EndHow, LiveConversation } from '../contracts/index.js';
import type {
  MeetingAudioMetric,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../contracts/meeting.js';
import { MeetingEndSchema } from '../contracts/meeting.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { applyPronunciations, type PronunciationMap } from '../speech/pronunciation.js';
import type { OperatorOutput } from '../takeover/service.js';
import { asksToLeave } from './behaviour/leave-phrase.js';
import { type GatedTextMedia, LineRefused, type LineRight } from './voice-gate.js';
import {
  asksToStart,
  COMING_WAIT_MS,
  EXPECTING_PAUSE_MS,
  EXPECTING_SETTLE_MS,
  EXPECTING_SILENCE_LINE,
  expectsOthers,
  isFillerOnly,
  isShortNegativeToExpecting,
  purposeLine,
  type Welcome,
  welcomeRoom,
} from './welcome.js';

/** The runtime id a call record of a text-joined meeting carries. */
export const MEETING_TEXT_RUNTIME_ID = 'meeting.text';

/** How often the loop polls `tick` for silence and duration. */
export const TEXT_SESSION_TICK_MS = 1000;

/** How long the last line may take. A way in that never says it is done does not keep the meeting open. */
export const LAST_LINE_MS = 20_000;

/** Interval timers; tests pass fake ones that fire only when a fake clock moves. */
export interface TextSessionTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** What happens when the conversation's outcome is to bring the operator in, and this way in cannot ring them. */
export interface TextSessionForward {
  /** Asks the operator and tells the meeting. Resolves with the signal that ends the wait. */
  ask(targetId: string): Promise<AbortSignal>;
  /** Nobody came: the conversation that takes a message; undefined when the meeting is being left. */
  message(): Promise<LiveConversation | undefined>;
}

export type MeetingDuplex = (input: {
  pcm: import('../contracts/meeting.js').MeetingPcm;
  media: TextMeetingMedia;
  conversation: LiveConversation;
  contact: ContactRef;
  signal: AbortSignal;
  mayInterrupt(text?: string, speaker?: string): boolean;
  report(metric: MeetingAudioMetric): void;
  onEvent(event: import('../contracts/index.js').RuntimeEvent): void;
  heard(): void;
  held(): boolean;
  failed(): void;
  /**
   * A line the captions brought: `answer` when the model gets the words and answers them; `stop` when somebody asked it
   * to be quiet who may not, which only cuts its line; otherwise nothing is left to do for the model.
   * `audioSent`: whether the speaker's sound actually reached the model for this line (false when it was blocked).
   */
  words(line: MeetingUtterance, audioSent?: boolean): 'answer' | 'stop' | 'none';
  /** What was said since the model was last given words, for it to know. */
  missed(): readonly string[];
  /** It only listens now (PANT-4301): not a sound of the model is played. */
  onlyListens?(): boolean;
  /** Told at the moment it begins to only listen; what is returned takes the call back. */
  onListens?(cb: () => void): () => void;
  /** The link to the model was closed because it only listens: the captions carry the meeting from here on. */
  unlinked?(): void;
}) => Promise<void>;

export interface TextSessionDeps {
  welcome?: Welcome;
  duplex?: MeetingDuplex;
  heard?(): void;
  held?(): boolean;
  onEvent?(event: import('../contracts/index.js').RuntimeEvent): void;
  /** The way in; the runner puts the gate around it that keeps a listener quiet (`voice-gate.ts`). */
  media: GatedTextMedia;
  mayInterrupt?(text?: string, speaker?: string): boolean;
  /**
   * Told of all that is heard, at once and also while the opening is said: true when it is a command to the
   * receptionist, such as to be quiet (PANT-4524). That is a turn whenever it is said.
   */
  hearCommand?(text: string, speaker?: string): boolean;
  /** It only listens now (PANT-4301): the captions are what is written down, and no sound goes to a speech model. */
  onlyListens?(): boolean;
  /** See `MeetingDuplex`. */
  onListens?(cb: () => void): () => void;
  /** The speech model was let go because it only listens. */
  onUnlinked?(): void;
  /**
   * It only listened, and that is over (PANT-4524): true once, and the speech model is linked again. Without it such
   * a runtime has nothing that answers.
   */
  speaksAgain?(): boolean;
  /** A model that answers by itself gets the words the meeting shows, and no sound (PANT-4527). */
  wordsFirst?(): boolean;
  /** What a model that gets words only has not had yet (PANT-4527). */
  missed?(): readonly string[];
  /** Before it is linked again: the model is given what was said meanwhile. */
  onRelink?(): void;
  /** Whether the answer to these words may still be said when it is time to say it; asked before the turn. */
  answerRight?(text: string, speaker?: string): () => boolean;
  /** Back in a meeting it left for a moment, and everybody was told before what is kept: its first line is no announcement. */
  returns?: boolean;
  onAudio?(metric: MeetingAudioMetric): void;
  conversation: LiveConversation;
  contact: ContactRef;
  timers: TextSessionTimers;
  tickMs?: number;
  /** Absent, a forward ends the session like any outcome. */
  forward?: TextSessionForward;
  /** Ends the conversation's record; `how` is what `end` was given, or undefined when the loop ended by itself. */
  finish?(how: EndHow | undefined): Promise<CallOutcome>;
  /** A line was spoken to close the conversation, outside a turn. */
  onSaid?(line: string): void;
  /**
   * A line of the opening or the welcome was said (PANT-4927): for the transcript only. The model is not told it, as
   * it may name the meeting.
   */
  onOpening?(line: string): void;
  onSpeech?(sessionId: string, speaker: 'caller' | 'agent' | 'none'): void;
  /** Operator pronunciation hints applied strictly to text sent to `media.speak`. */
  pronunciations?: PronunciationMap | (() => PronunciationMap | undefined);
}

export interface TextSession {
  readonly runtimeId: string;
  /** What operator takeover speaks through: the same media, outside a model turn. */
  readonly output: OperatorOutput;
  /** Resolves once the opening line has been spoken (or the session ended before it could be). */
  readonly announced: Promise<void>;
  /**
   * Says a line outside a turn. With `whole`, somebody who speaks meanwhile does not cut it off. Rejects with
   * `LineRefused` when it only listens by the time the line is due and `right` does not let it through.
   * A function is asked for its words when it is their turn.
   */
  say(line: string | (() => string), opts?: { whole?: boolean; right?: LineRight }): Promise<void>;
  /** True while a line is being said, or waits to be. */
  speaking(): boolean;
  /** Settles with the conversation's one outcome. */
  readonly done: Promise<CallOutcome>;
  /**
   * Ends the loop: speaks `line` when given and the media can still speak, then finishes the
   * conversation with `how`. Idempotent: a second call returns the same outcome.
   */
  end(how: EndHow, line?: string): Promise<CallOutcome>;
}

/** A line that was not said because it only listens now is no failure. */
const unlessRefused = (error: unknown): void => {
  if (!(error instanceof LineRefused)) throw error;
};

const isMeetingEnd = (signal: MeetingStateSignal) => MeetingEndSchema.safeParse(signal).success;

export function startTextSession(deps: TextSessionDeps): TextSession {
  const { media, conversation, contact, timers } = deps;
  const stopper = new AbortController();
  const queue: MeetingUtterance[] = [];
  /** The conversation that is held now: the first, or the one that takes a message after it. */
  let current = conversation;
  let wake: () => void = () => {};
  /** Nothing heard is a turn: the opening line has not been spoken, or the session is over. */
  let deaf = true;
  let speaking: 'reply' | 'line' | 'whole' | undefined;
  let mouth: Promise<void> = Promise.resolve();
  let gone = false;
  let endEvent = false;
  let requested: { how: EndHow; line?: string; right?: LineRight } | undefined;
  /** The speech model was let go: what the captions bring are the turns now, also when it speaks again. */
  let captioned = false;
  let finished: Promise<CallOutcome> | undefined;
  /**
   * After the opening asked whether anyone else is coming (PANT-4924): `asked` until the first real answer or
   * `EXPECTING_PAUSE_MS` of quiet, `coming` while it waits for somebody they said is on the way.
   */
  let expecting: 'asked' | 'coming' | undefined;
  /** How many guests were there when it asked; one more is the person they waited for. */
  let askedWith = 0;
  let expectingTimer: unknown;

  function stopExpecting(): void {
    expecting = undefined;
    if (expectingTimer !== undefined) timers.clearInterval(expectingTimer);
    expectingTimer = undefined;
  }

  /** `fire` runs once, after `ms`, unless the wait ended first. */
  function expectFor(ms: number, fire: () => void): void {
    if (expectingTimer !== undefined) timers.clearInterval(expectingTimer);
    const handle = timers.setInterval(() => {
      timers.clearInterval(handle);
      if (expectingTimer !== handle) return;
      expectingTimer = undefined;
      // Something heard and not yet handled is the answer.
      if (queue.length || stopper.signal.aborted) return;
      fire();
    }, ms);
    expectingTimer = handle;
  }

  /** The wait is over without an answer that asked for anything: the purpose is asked, after `before` when given. */
  function askPurpose(before?: string): void {
    stopExpecting();
    if (!deps.welcome || deps.onlyListens?.() === true || deps.welcome.asks?.() === false) return;
    const ask = purposeLine(deps.welcome.lines().purpose);
    if (before !== undefined) void say(before, { whole: true, kept: true }).catch(unlessRefused);
    if (ask) void say(ask, { whole: true, kept: true }).catch(unlessRefused);
  }

  /** Somebody new came in while it waited: they missed what is kept, so they are told before the purpose is asked. */
  function arrivedMeanwhile(): void {
    if (expecting === undefined || !deps.welcome || (deps.welcome.guests() ?? 0) <= askedWith) return;
    stopExpecting();
    if (deps.onlyListens?.() === true || deps.welcome.asks?.() === false) return;
    const { notice, purpose } = deps.welcome.lines();
    const line = `${notice} ${purposeLine(purpose)}`.trim();
    if (line) void say(line, { whole: true, right: 'required', kept: true }).catch(unlessRefused);
  }
  stopper.signal.addEventListener('abort', stopExpecting, { once: true });
  /**
   * Words heard before the welcome says anything, while the first guest is given time to arrive (PANT-4924): they
   * are the guest's own opening, kept and taken as turns once the welcome is over.
   */
  let early: { text: string; utterance: MeetingUtterance }[] | undefined;

  const kick = () => {
    const resolve = wake;
    wake = () => {};
    resolve();
  };

  const resolvePronunciations = (): PronunciationMap | undefined =>
    typeof deps.pronunciations === 'function' ? deps.pronunciations() : deps.pronunciations;

  /**
   * `text` may be worked out at the moment it is said: what was right when it was queued may not be any more. `kept`:
   * once said, the words are kept as they were said, as part of the opening.
   */
  function say(
    text: string | (() => string),
    opts: { whole?: boolean; reply?: boolean; speechEnd?: number; right?: LineRight; kept?: boolean } = {},
  ): Promise<void> {
    const said = mouth.then(async () => {
      if (gone) return;
      const words = typeof text === 'string' ? text : text();
      if (words === '') return;
      speaking = opts.whole ? 'whole' : opts.reply ? 'reply' : 'line';
      try {
        deps.onSpeech?.(current.sessionId, 'agent');
        const line = applyPronunciations(words, resolvePronunciations());
        if (opts.right !== undefined) await media.speak(line, opts.speechEnd, opts.right);
        else if (opts.speechEnd === undefined) await media.speak(line);
        else await media.speak(line, opts.speechEnd);
        if (opts.kept === true) deps.onOpening?.(words);
      } finally {
        speaking = undefined;
        if (!queue.length) deps.onSpeech?.(current.sessionId, 'none');
      }
    });
    mouth = said.catch(() => {});
    return said;
  }

  // Browser TTS supplies no word offsets. Drop the interrupted reply from model
  // history instead of assuming the caller heard a complete answer.
  function interruptible(text?: string, speaker?: string) {
    if (deps.mayInterrupt?.(text, speaker) === false) return false;
    if (deaf || stopper.signal.aborted || !speaking || speaking === 'whole') return false;
    if (media.listen && speaking === 'reply') {
      speaking = 'line';
      current.noteInterrupted?.('');
    }
    return true;
  }

  media.onUtterance((utterance) => {
    if (stopper.signal.aborted || utterance.kind === 'chat') return;
    const text = utterance.text.trim();
    if (early && deaf && text.length > 0 && deps.hearCommand?.(text, utterance.speaker) !== true) {
      early.push({ text, utterance });
      return;
    }
    if (text.length === 0 || (deps.hearCommand?.(text, utterance.speaker) !== true && deaf)) return;
    deps.onSpeech?.(current.sessionId, 'caller');
    current.noteActivity?.();
    if (interruptible(text, utterance.speaker)) media.interrupt();
    if (current.realtime && !captioned && deps.onlyListens?.() !== true) return;
    take(text, utterance);
  });

  function take(text: string, { speechEnd, speaker, saidAt }: MeetingUtterance): void {
    queue.push({
      text,
      speechEnd,
      ...(speaker === undefined ? {} : { speaker }),
      ...(saidAt === undefined ? {} : { saidAt }),
    });
    kick();
  }

  // Without words it says whether the model may hear the sound itself.
  const mayAnswer = (text?: string, speaker?: string): boolean =>
    deps.onlyListens?.() !== true &&
    !(text === undefined && deps.wordsFirst?.() === true) &&
    (deps.mayInterrupt?.(text, speaker) ?? true);

  /**
   * A caption while the model is linked (PANT-4527). Once: the model answers it, or it is a turn here, which is kept
   * and gets a fixed answer at most.
   */
  function words(line: MeetingUtterance, audioSent?: boolean): 'answer' | 'stop' | 'none' {
    const text = line.text.trim();
    if (text === '' || stopper.signal.aborted) return 'none';
    const holding = deps.held?.() === true;
    const hears = !holding && mayAnswer();
    const command = deps.hearCommand?.(text, line.speaker) === true;
    if (!holding && !command && !hears && mayAnswer(text, line.speaker)) return 'answer';
    // The model hears the sound itself (and writes it down), unless no sound was sent for this line.
    if (!command && (audioSent === true || (hears && audioSent !== false))) return 'none';
    deps.onSpeech?.(current.sessionId, 'caller');
    deps.heard?.();
    take(text, line);
    return command ? 'stop' : 'none';
  }
  media.onState((signal) => {
    if (!isMeetingEnd(signal)) return;
    gone = true;
    requested ??= { how: { by: 'caller_hung_up' } };
    stopper.abort();
  });

  let markAnnounced: () => void = () => {};
  const announced = new Promise<void>((resolve) => {
    markAnnounced = resolve;
  });

  /** The speech model hears the room and speaks in it, until it only listens. */
  async function link(held: LiveConversation, failed: () => void): Promise<void> {
    if (!deps.duplex || !media.pcm) return;
    await deps.duplex({
      pcm: media.pcm(),
      media,
      conversation: held,
      contact,
      signal: stopper.signal,
      mayInterrupt: mayAnswer,
      words,
      missed: () => deps.missed?.() ?? [],
      report: (metric) => deps.onAudio?.(metric),
      heard: () => deps.heard?.(),
      held: () => deps.held?.() ?? false,
      onEvent: (event) => deps.onEvent?.(event),
      failed,
      onlyListens: () => deps.onlyListens?.() === true,
      ...(deps.onListens === undefined ? {} : { onListens: deps.onListens }),
      unlinked() {
        captioned = true;
        deps.onUnlinked?.();
      },
    });
  }

  /** Says the opening line, then takes turns until the conversation is decided or the session stops. */
  async function converse(): Promise<void> {
    const held = current;
    const duplexed = () =>
      held.realtime !== undefined &&
      deps.duplex !== undefined &&
      media.pcm !== undefined &&
      deps.onlyListens?.() !== true;
    // Listening starts before the welcome, so an answer to it is heard and not only read from the captions (PANT-4924).
    let listening = false;
    if (deps.welcome && held === conversation && media.listen && !duplexed()) {
      media.listen(interruptible, (metric) => deps.onAudio?.(metric));
      listening = true;
    }
    if (deps.welcome && held === conversation && !duplexed()) early = [];
    try {
      if (deps.welcome && held === conversation) {
        const ready = await welcomeRoom(
          deps.welcome,
          timers,
          stopper.signal,
          media,
          held,
          contact,
          (line, right) => {
            // Once it speaks, words are the room's answer or talk over the welcome, as before.
            if (early?.length === 0) early = undefined;
            return say(line, { whole: true, right, kept: true });
          },
          () => {
            expecting = 'asked';
            askedWith = deps.welcome?.guests() ?? 0;
          },
        );
        if (!ready) {
          stopper.abort();
          return;
        }
      } else if (held.openingLine) {
        const right = held === conversation && deps.returns !== true ? 'required' : undefined;
        await say(() => held.openingLine ?? '', { right, kept: true }).catch(unlessRefused);
      }
      // Only when it was said: nothing is recorded in a room that was not told.
      markAnnounced();
    } finally {
      deaf = false;
    }
    const kept = early ?? [];
    early = undefined;
    if (!stopper.signal.aborted && held === conversation) {
      if (duplexed()) {
        // The speech model hears the answer itself.
        stopExpecting();
        captioned = false;
        await link(held, () => stopper.abort());
      } else {
        captioned = true;
        if (!listening) media.listen?.(interruptible, (metric) => deps.onAudio?.(metric));
        // The question has been played; the room gets its time to answer once the last of it has reached them.
        if (expecting === 'asked')
          expectFor(EXPECTING_SETTLE_MS + EXPECTING_PAUSE_MS, () => askPurpose(EXPECTING_SILENCE_LINE));
        for (const { text, utterance } of kept) take(text, utterance);
      }
    } else stopExpecting();
    const timer = timers.setInterval(() => {
      if (captioned && held === conversation && deps.duplex && media.pcm && deps.speaksAgain?.() === true) {
        deps.onRelink?.();
        captioned = false;
        const back = () => {
          captioned = true;
          deps.onUnlinked?.();
        };
        // Linked again it is worth less than the meeting: when that fails the captions go on.
        void link(held, () => (held.outcome() === undefined ? back() : stopper.abort())).catch(back);
      }
      arrivedMeanwhile();
      held.tick();
      if (held.outcome() !== undefined) kick();
    }, deps.tickMs ?? TEXT_SESSION_TICK_MS);
    try {
      const stop = AbortSignal.any([held.signal, stopper.signal]);
      await turns(stop, () => held.outcome() !== undefined);
    } finally {
      timers.clearInterval(timer);
    }
  }

  /** Hands what is heard to the conversation, one turn at a time, until `stop` or `over`. */
  async function turns(stop: AbortSignal, over: () => boolean): Promise<void> {
    stop.addEventListener('abort', kick, { once: true });
    for (;;) {
      if (endEvent || stop.aborted || over()) return;
      const heard = queue.shift();
      if (heard === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }

      if (expecting !== undefined && current === conversation && deps.welcome) {
        const listens = deps.onlyListens?.() === true || deps.welcome.asks?.() === false;
        const isControl =
          deps.hearCommand?.(heard.text, heard.speaker) === true ||
          detectStopRequest(heard.text) ||
          asksToLeave(heard.text, { receptionistName: deps.welcome.name, group: true });
        if (listens || isControl) {
          stopExpecting();
        } else {
          if (isFillerOnly(heard.text)) continue;
          const right = deps.answerRight?.(heard.text, heard.speaker);
          // An answer to the welcome is no turn, but it was said after the room was told: it is kept (PANT-4927).
          if (expectsOthers(heard.text)) {
            current.lastWords?.(heard.text);
            if (expecting === 'asked') {
              expecting = 'coming';
              expectFor(COMING_WAIT_MS, () => askPurpose());
            }
            await say("Got it, take your time. Just let me know whenever you're ready to get started.", {
              whole: true,
              right,
              kept: true,
            }).catch(unlessRefused);
            continue;
          }
          stopExpecting();
          if (asksToStart(heard.text, deps.welcome.name) || isShortNegativeToExpecting(heard.text, deps.welcome.name)) {
            current.lastWords?.(heard.text);
            const ask = purposeLine(deps.welcome.lines().purpose);
            if (ask) await say(ask, { whole: true, right, kept: true }).catch(unlessRefused);
            continue;
          }
        }
      }

      const turn: Turn = {
        sessionId: current.sessionId,
        contact,
        modality: 'text',
        parts: [{ type: 'text', text: heard.text, origin: 'party' }],
      };
      if (heard.speaker !== undefined) current.noteSpeaker?.(heard.speaker, heard.saidAt);
      let speechEnd = heard.speechEnd;
      const right = deps.answerRight?.(heard.text, heard.speaker);
      for await (const event of current.handler(turn, stop)) {
        if (event.type === 'reply') {
          await say(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''), {
            reply: true,
            speechEnd,
            right,
          }).catch(unlessRefused);
          // Told to only listen before or while it was said: what nobody heard is not part of the conversation.
          if (right?.() === false) current.noteInterrupted?.('');
          speechEnd = undefined;
        } else if (event.type === 'end') {
          endEvent = true;
        }
      }
    }
  }
  async function loop(): Promise<void> {
    await converse();
    if (conversation.realtime) stopper.abort();
    const action = conversation.outcome()?.action;
    if (deps.forward === undefined || action?.type !== 'forward' || stopper.signal.aborted) return;
    endEvent = false;
    const waited = await deps.forward.ask(action.targetId);
    await turns(AbortSignal.any([waited, stopper.signal]), () => false);
    if (endEvent || stopper.signal.aborted) return;
    const second = await deps.forward.message();
    if (second === undefined || stopper.signal.aborted) return;
    // Said to the one that was waiting; the next one starts with its own question.
    queue.length = 0;
    deaf = true;
    current = second;
    await converse();
  }

  function finish(): Promise<CallOutcome> {
    finished ??= (async () => {
      deaf = true;
      const outcome = current.outcome();
      // A conversation a limit ended between turns had no turn to say its closing line from.
      const line = endEvent ? undefined : (requested?.line ?? outcome?.finalLine);
      if (line !== undefined && !gone) {
        let timer: unknown;
        const late = new Promise<void>((resolve) => {
          timer = timers.setInterval(resolve, LAST_LINE_MS);
        });
        const said = say(line, { right: requested?.right }).then(
          () => deps.onSaid?.(line),
          () => {},
        );
        await Promise.race([said, late]);
        timers.clearInterval(timer);
      }
      if (deps.finish !== undefined) return deps.finish(requested?.how);
      return conversation.finish(requested?.how ?? endHow(conversation.outcome()));
    })();
    return finished;
  }

  const done = loop().then(finish, (error: unknown) => finish().then(() => Promise.reject(error)));
  done.catch(() => {});

  const end = (how: EndHow, line?: string, right?: LineRight): Promise<CallOutcome> => {
    requested ??= { how, ...(line === undefined ? {} : { line }), right };
    stopper.abort();
    kick();
    if (speaking !== undefined) media.interrupt();
    return done;
  };

  return {
    runtimeId: MEETING_TEXT_RUNTIME_ID,
    announced,
    done,
    say,
    speaking: () => speaking !== undefined,
    output: {
      operatorSpeech: true,
      speak: (_sessionId, text) => say(text, { right: 'person' }),
      async terminate(_sessionId, _reasonCode, opts) {
        await end({ by: 'operator_ended' }, opts?.speak, 'person');
      },
    },
    end,
  };
}

function endHow(outcome: ReturnType<LiveConversation['outcome']>): EndHow {
  if (outcome === undefined) return { by: 'caller_hung_up' };
  if (outcome.action.type === 'forward') {
    return {
      by: 'forward_result',
      result: { targetId: outcome.action.targetId, mode: 'simulated', reached: 'unknown' },
    };
  }
  return { by: 'engine' };
}
