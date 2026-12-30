// The text session runner (c4-channel-message-contract, plan section 4.1): the one place where a text
// channel's inbound messages become engine turns. An adapter writes only the parts of the message
// contract; `runTextChannel` adds the one `run(host, signal)` and keeps every session rule: one session
// per thread and author, one message per turn, the host's message-only mode, idle ends, the flood
// limits, the audience, and the inbound and outbound text rules. Nothing reaches the other party
// that did not come out of a turn, which the output guard has already passed, or is one of the
// fixed lines in `lines.ts`.
import type { ContentPart, Turn } from '@cardea/conversation';
import { deriveContactId } from '../../contracts/contact.js';
import type {
  CallOutcome,
  ConversationHost,
  EndHow,
  ExternalAuthor,
  InboundEvent,
  LiveConversation,
  MessageChannelAdapter,
  MessageChannelParts,
  ThreadRef,
} from '../../contracts/index.js';
import { StoppedError } from '../../contracts/outgoing.js';
import type { ConversationEventBus } from '../../events/bus.js';
import type { ObserveReasonNote, TextChannelNote } from '../../events/types.js';
import { type ChannelGate, type FIXED_PARTS, type Outgoing, replyPart } from '../../outgoing/message.js';
import { RecordingNotChosenError } from '../../recording/host.js';
import type { TextPairing } from '../pairing.js';
import { INBOUND_TEXT_CAP, type TextChannelLimits, textLimits } from './limits.js';
import { TEXT_LINES } from './lines.js';
import { cleanInbound, splitReply } from './text.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How many message references and told threads are remembered before the oldest are dropped. */
const REMEMBERED = 10_000;

export type TextAudience = 'operator_only' | 'guests';

/** The parts of `host.begin` a channel may fill in from the message that opens a session. */
export type SessionBeginning = Pick<Parameters<ConversationHost['begin']>[0], 'identity' | 'inbound'>;

/**
 * What the runner noted, for the operator's log and the tests. Ids and counts only, never the
 * other party's text. Notes on a session are also published as `channel.note` events.
 */
export type TextRunnerNote =
  | { note: TextChannelNote; sessionId: string; parts?: number; why?: ObserveReasonNote }
  | { note: 'mention_answered' | 'ignored_shared'; threadId: string }
  | { note: 'audience_refused' | 'unavailable'; contactId: string }
  | {
      note: 'limit_reached';
      limit: 'messagesPerMinute' | 'sessionsPerDay' | 'connectionSessionsPerDay';
      contactId: string;
      told: boolean;
    };

export interface TextTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HeldReplyDraft {
  readonly sessionId: string;
  readonly thread: ThreadRef;
  readonly inReplyTo: string;
  readonly contactId: string;
  readonly text: string;
  /** Whether the words of this reply may be kept, as the recording policy said when it was written. */
  readonly keep?: boolean;
  /** Why it was not sent, when the check before sending stopped it. */
  readonly stopped?: string;
  /** How many parts of the same reply were given to the platform before it: this is the rest of it. */
  readonly partsLeft?: number;
}

/** An approved reply, sent through the running channel. */
export interface ApprovedReply {
  readonly id: string;
  readonly thread: ThreadRef;
  readonly contactId: string;
  readonly inReplyTo?: string;
  readonly text: string;
  readonly automatic?: boolean;
  /** What the approver had seen of the conversation: the mark `replies.show` gave them. */
  readonly seen?: string;
}

/** One message of a thread, for the record of what was heard and what left. */
export interface TextLine {
  readonly thread: ThreadRef;
  /** The address it is with: the author's own id, or the group's in a shared thread. */
  readonly contactId: string;
  readonly at: string;
}

/** The durable record of what a channel hears (s46-record); the gate writes down what leaves. */
export interface TextRecord {
  heard(line: TextLine & { ref: string }): Promise<void>;
  /** The session a message heard was taken into, and its words when they are kept. */
  words(line: { thread: ThreadRef; ref: string; contactId: string; sessionId: string; words?: string }): Promise<void>;
}

export interface TextRunnerDeps {
  /** The receptionist's salt: contact ids are derived with it from the adapter's identity kind and the author's id. */
  salt: string;
  /** Who the channel talks to, asked on every message; `operator_only` holds no conversation. */
  audience(): TextAudience;
  /** Whether outgoing replies on this channel are held for operator approval (D61). */
  repliesHold?(): boolean;
  /** Stores a held reply draft and notifies the operator; called instead of delivering when `repliesHold()` is true. */
  onHoldReply?(draft: HeldReplyDraft): Promise<void>;
  /** Where every message heard is written down at that moment. */
  record?: TextRecord;
  /** The check every message passes before it leaves (s46-gate); without it nothing is sent. */
  gate?: ChannelGate;
  /** The contact id a session is keyed on, from the author's own id; identity by default (`c4-contact-identity-linking`). */
  resolveContact?(aliasId: string): string | Promise<string>;
  /**
   * Linking a chat account to a phone (channels plan 4.4). Absent, or with an identity that does not
   * declare `selfPairing`, the words `link` and `unlink` are ordinary text.
   */
  pairing?: TextPairing;
  clock: { now(): number };
  timers?: TextTimers;
  /**
   * Idle time and flood limits; checked against their upper bounds. `null` turns one off. A function
   * is asked each time a limit applies, so a changed setting holds from the next message.
   */
  limits?: Partial<TextChannelLimits> | (() => Partial<TextChannelLimits>);
  /** Where session notes are published as `channel.note`: the receptionist's bus and this channel's id. */
  events?: { bus: ConversationEventBus; scopeId: string; channelId: string };
  onNote?(note: TextRunnerNote): void;
  /**
   * Whether a message is only observed (PANT-2937), and why: it joins its thread's session as the
   * other party's line, is published as heard, and gets no model turn, no reply and no fixed line.
   * Asked before the audience, so a channel that serves the operator only still keeps its sessions.
   */
  observe?(event: Extract<InboundEvent, { type: 'message' }>): ObserveReasonNote | undefined;
  /** The session a message was taken into, observed or queued for a turn, and the contact of that session. */
  taken?(event: Extract<InboundEvent, { type: 'message' }>, sessionId: string, contactId: string): void;
  /**
   * What the channel knows about the sender of a message that opens a session (PANT-2985): who the
   * replies go to as the channel verified them, and how inbound triage routed the message. Handed to
   * `host.begin` with the session; a session already open keeps what it began with.
   */
  beginWith?(event: Extract<InboundEvent, { type: 'message' }>): SessionBeginning | undefined;
  /** A failure the runner kept going past (a delivery or a record that failed). */
  onError?(error: unknown): void;
}

/** A running text channel; `settled` resolves once every taken message has had its turn (tests). */
export interface TextChannel extends MessageChannelAdapter {
  settled(): Promise<void>;
  /** Resumes a session that was waiting for a held reply to be approved or dropped. */
  resumeHeldReply?(sessionId: string): void;
  /** Sends a held reply the operator approved. Throws as the gate does when it did not leave. */
  sendReply(reply: ApprovedReply): Promise<{ text: string }>;
}

type FixedPart = (typeof FIXED_PARTS)[number];

interface Pending {
  messageRef: string;
  text: string;
  cut: boolean;
  attachments: number;
}

interface Session {
  readonly key: string;
  readonly thread: ThreadRef;
  readonly live: LiveConversation;
  readonly contact: Turn['contact'];
  /** The address the thread is with, whatever contact it is linked to. */
  readonly aliasId: string;
  /** The message heard last: a closing line belongs to its answer. */
  lastRef: string;
  readonly queue: Pending[];
  running: Promise<void> | undefined;
  waitingForReply: boolean;
  idle: unknown;
  ended: Promise<CallOutcome> | undefined;
  endEvent: boolean;
  /** Aborted when the other party leaves, so a turn still being answered stops. */
  readonly left: AbortController;
}

/** The message a line answers. */
interface Asked {
  readonly thread: ThreadRef;
  /** The address the thread is with: the author's, or the group's in a shared thread. */
  readonly contactId: string;
  readonly messageRef: string;
}

/** Where a line goes, and the conversation it belongs to, when there is one. */
interface To {
  readonly thread: ThreadRef;
  readonly contactId: string;
  readonly messageRef: string;
  readonly live?: LiveConversation;
}

/** A line of a running conversation, as the gate knows it. */
type LiveLine =
  { readonly purpose: 'answer'; readonly answers: { ref: string; part: string } } | { readonly purpose: 'operator' };

interface Window {
  start: number;
  count: number;
  told: boolean;
}

/** Remembers up to `REMEMBERED` keys, dropping the oldest. */
class Bounded<V> extends Map<string, V> {
  override set(key: string, value: V): this {
    super.delete(key);
    super.set(key, value);
    if (this.size > REMEMBERED) super.delete(this.keys().next().value as string);
    return this;
  }
}

const textOf = (parts: readonly ContentPart[]) => parts.map((p) => (p.type === 'text' ? p.text : '')).join('');

/** A group or a channel with several people is one address of its own: nobody in it is the person written to. */
export const groupContactId = (salt: string, of: Pick<MessageChannelParts, 'identity'>, thread: ThreadRef): string =>
  deriveContactId(salt, of.identity.kind, `group:${thread.id}`);

/** The parts of a text adapter plus the runner's `run`: the complete text channel. */
export function runTextChannel(parts: MessageChannelParts, deps: TextRunnerDeps): TextChannel {
  const given = deps.limits;
  const fixed = typeof given === 'function' ? undefined : textLimits(given);
  const limits = (): Readonly<TextChannelLimits> => fixed ?? textLimits((given as () => Partial<TextChannelLimits>)());
  const timers: TextTimers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const resolveContact = deps.resolveContact ?? ((aliasId: string) => aliasId);
  const showsProgress = parts.traits.features.includes('progress') && parts.progress !== undefined;
  const stop = new AbortController();

  let host: ConversationHost | undefined;
  let inbound: Promise<void> = Promise.resolve();
  let sessionSeq = 0;
  const sessions = new Map<string, Session>();
  /** Every message the runner took, by thread and reference: queued in a session, or answered. */
  const refs = new Bounded<{ session: Session; state: 'queued' | 'answered' }>();
  const mentionTold = new Bounded<true>();
  const toldToday = new Bounded<number>();
  const perMinute = new Map<string, Window>();
  const perDay = new Map<string, Window>();
  const connection: Window = { start: 0, count: 0, told: false };

  const note = (n: TextRunnerNote) => {
    deps.onNote?.(n);
    if (deps.events === undefined || !('sessionId' in n)) return;
    deps.events.bus.publish({
      type: 'channel.note',
      scopeId: deps.events.scopeId,
      sessionId: n.sessionId,
      channel: { id: deps.events.channelId, kind: 'message' },
      data: {
        note: n.note,
        ...(n.parts === undefined ? {} : { parts: n.parts }),
        ...(n.why === undefined ? {} : { why: n.why }),
      },
    });
  };
  const failed = (error: unknown) => deps.onError?.(error);
  /** Turns and ends in flight, for `settled`. */
  const work = new Set<Promise<unknown>>();
  const track = <T>(promise: Promise<T>): Promise<T> => {
    const settledOne: Promise<boolean> = promise.then(
      () => work.delete(settledOne),
      () => work.delete(settledOne),
    );
    work.add(settledOne);
    return promise;
  };
  const at = () => new Date(deps.clock.now()).toISOString();
  /** What the gate is told of a line, and how the platform gets it. */
  const pass = async (to: Omit<To, 'messageRef'>, text: string, of: LiveLine) => {
    if (deps.gate === undefined) throw new StoppedError('Not sent: this channel has no check before sending.');
    const sessionId = to.live?.sessionId;
    const words = to.live?.keptWords?.({ said: text });
    await deps.gate.send(
      {
        ...of,
        thread: to.thread.id,
        text,
        to: { contactIds: [to.contactId] },
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(words === undefined ? {} : { words }),
      },
      (permit) => parts.deliver(to.thread, text, permit, of.purpose === 'answer' ? of.answers.ref : undefined),
    );
  };
  /** One part of the answer to a message heard: `sent`, `failed`, or why the check stopped it. */
  const deliver = async (to: To, text: string, part: string): Promise<'sent' | 'failed' | { stopped: string }> => {
    try {
      await pass(to, text, { purpose: 'answer', answers: { ref: to.messageRef, part } });
      return 'sent';
    } catch (error) {
      failed(error);
      return error instanceof StoppedError ? { stopped: error.message } : 'failed';
    }
  };
  const toSession = (session: Session, messageRef = session.lastRef): To => ({
    thread: session.thread,
    contactId: session.aliasId,
    live: session.live,
    messageRef,
  });

  /** Tells the adapter that a message has had its answer, or the fixed line that says why it gets none. */
  function answered(asked: Asked, refused?: string): void {
    try {
      parts.answered?.(asked.thread, asked.messageRef, refused);
    } catch (error) {
      failed(error);
    }
  }

  /** Counts one more in a fixed window; true while within `max`. */
  function within(window: Window, max: number | null, span: number): boolean {
    if (max === null) return true;
    const now = deps.clock.now();
    if (now - window.start >= span) Object.assign(window, { start: now, count: 0, told: false });
    window.count += 1;
    return window.count <= max;
  }

  function windowOf(map: Map<string, Window>, key: string): Window {
    const found = map.get(key);
    if (found !== undefined) return found;
    const window = { start: deps.clock.now(), count: 0, told: false };
    map.set(key, window);
    return window;
  }

  /** Over a limit: one fixed line per window, then silence. */
  async function overLimit(
    window: Window,
    limit: Extract<TextRunnerNote, { note: 'limit_reached' }>['limit'],
    contactId: string,
    asked: Asked,
  ) {
    const told = !window.told;
    window.told = true;
    note({ note: 'limit_reached', limit, contactId, told });
    if (told) await deliver(asked, TEXT_LINES.flood, 'flood');
    answered(asked, TEXT_LINES.flood);
  }

  /** One fixed line per key per day. */
  async function oncePerDay(key: string, asked: Asked, line: string, part: FixedPart): Promise<void> {
    const at = toldToday.get(key);
    if (at === undefined || deps.clock.now() - at >= DAY_MS) {
      toldToday.set(key, deps.clock.now());
      await deliver(asked, line, part);
    }
    answered(asked, line);
  }

  function armIdle(session: Session) {
    const { idleMinutes } = limits();
    timers.clearTimeout(session.idle);
    if (idleMinutes === null) return;
    session.idle = timers.setTimeout(() => {
      if (session.running || session.waitingForReply) armIdle(session);
      else void end(session, { by: 'caller_hung_up' });
    }, idleMinutes * MINUTE_MS);
  }

  /** Ends a session once: the closing line if a limit ended it between turns, then the record. */
  function end(session: Session, how: EndHow): Promise<CallOutcome> {
    if (session.ended !== undefined) return session.ended;
    timers.clearTimeout(session.idle);
    if (sessions.get(session.key) === session) sessions.delete(session.key);
    session.ended = Promise.resolve().then(async () => {
      for (const pending of session.queue.splice(0)) {
        refs.delete(`${session.thread.id}\u0000${pending.messageRef}`);
        answered({ ...toSession(session), messageRef: pending.messageRef }, TEXT_LINES.unavailable);
      }
      const outcome = session.live.outcome();
      if (how.by === 'engine' && outcome?.finalLine !== undefined && !session.endEvent) {
        await deliver(toSession(session), outcome.finalLine, 'closing');
      }
      return session.live.finish(how);
    });
    track(session.ended).catch(failed);
    return session.ended;
  }

  /** How a session the conversation itself ended is finished: the host's outcome, or the operator. */
  const endedHow = (session: Session): EndHow =>
    session.live.outcome() === undefined ? { by: 'operator_ended' } : { by: 'engine' };

  /** Runs the queued messages of a session one turn at a time. */
  function pump(session: Session) {
    if (session.running || session.ended || session.waitingForReply) return;
    session.running = track(
      (async () => {
        // Yield once, so `running` is set before the `finally` below clears it, even with nothing
        // queued (a held reply resumed): otherwise it stayed set and the session took no next turn.
        await undefined;
        try {
          while (
            session.queue.length > 0 &&
            session.ended === undefined &&
            !session.live.signal.aborted &&
            !session.waitingForReply
          ) {
            const pending = session.queue.shift() as Pending;
            refs.set(`${session.thread.id}\u0000${pending.messageRef}`, { session, state: 'answered' });
            const asked = toSession(session, pending.messageRef);
            try {
              await turn(session, pending);
              answered(asked);
            } catch (error) {
              answered(asked, TEXT_LINES.unavailable);
              throw error;
            }
            if (session.endEvent || session.live.outcome() !== undefined) break;
          }
        } catch (error) {
          failed(error);
        } finally {
          session.running = undefined;
        }
        if (session.ended) return;
        if (session.endEvent || session.live.outcome() !== undefined || session.live.signal.aborted) {
          await end(session, endedHow(session)).catch(() => {});
        } else if (session.queue.length > 0) {
          pump(session);
        }
      })(),
    );
  }

  async function turn(session: Session, pending: Pending) {
    const turnParts: (ContentPart & { origin: 'party' })[] = [];
    if (pending.text.length > 0) turnParts.push({ type: 'text', text: pending.text, origin: 'party' });
    if (pending.cut) {
      turnParts.push({
        type: 'text',
        text: `[The message was cut at ${INBOUND_TEXT_CAP} characters.]`,
        origin: 'party',
      });
    }
    if (pending.attachments > 0) {
      const files = pending.attachments === 1 ? '1 attachment' : `${pending.attachments} attachments`;
      turnParts.push({ type: 'text', text: `[${files}, not opened]`, origin: 'party' });
    }
    if (showsProgress) await parts.progress?.(session.thread, true).catch(failed);
    const replies: string[] = [];
    try {
      const events = session.live.handler(
        { sessionId: session.live.sessionId, contact: session.contact, modality: 'text', parts: turnParts },
        AbortSignal.any([session.live.signal, session.left.signal, stop.signal]),
      );
      // Each reply event has already passed the output guard; nothing is sent while the turn streams.
      for await (const event of events) {
        if (event.type === 'reply') replies.push(textOf(event.reply.parts));
        else if (event.type === 'end') session.endEvent = true;
      }
    } finally {
      if (showsProgress) await parts.progress?.(session.thread, false).catch(failed);
    }
    const nonEmpty = replies.filter((r) => r.trim().length > 0);
    if (nonEmpty.length > 0 && deps.repliesHold?.() === true) {
      await hold(session, pending.messageRef, nonEmpty.join('\n\n'));
    } else {
      await sendAll(session, nonEmpty, pending.messageRef);
    }
    if (pending.attachments > 0 && session.live.outcome()?.action.type !== 'forward') {
      await deliver(toSession(session, pending.messageRef), TEXT_LINES.files, 'files');
    }
  }

  /** Keeps a reply for the operator; the conversation takes no next turn until they have dealt with it. */
  async function hold(
    session: Session,
    inReplyTo: string,
    text: string,
    rest?: { stopped: string; partsLeft: number },
  ) {
    if (deps.onHoldReply === undefined) throw new Error('a reply could not be kept for the operator');
    session.waitingForReply = true;
    try {
      await deps.onHoldReply({
        sessionId: session.live.sessionId,
        thread: session.thread,
        inReplyTo,
        contactId: session.contact.contactId,
        text,
        keep: session.live.keptWords?.({ said: text }) !== undefined,
        ...rest,
      });
    } catch (error) {
      session.waitingForReply = false;
      throw error;
    }
  }

  /** Sends the replies of one turn; what the check stops is kept for the operator, with all that follows it. */
  async function sendAll(session: Session, replies: readonly string[], inReplyTo: string) {
    const to = toSession(session, inReplyTo);
    let n = 0;
    for (const [at, text] of replies.entries()) {
      const split = splitReply(text, parts.limits.maxTextLength);
      for (const [from, part] of split.parts.entries()) {
        const result = await deliver(to, part, replyPart(n));
        if (typeof result !== 'object') {
          n++;
          continue;
        }
        const rest = [split.parts.slice(from).join('\n'), ...replies.slice(at + 1)].join('\n\n');
        if (deps.onHoldReply !== undefined) await hold(session, inReplyTo, rest, { ...result, partsLeft: n });
        return;
      }
      if (split.cut) note({ note: 'reply_cut', sessionId: session.live.sessionId, parts: split.parts.length });
    }
  }

  /** The channel's view of a message's sender for `host.begin`; a failure there leaves it out. */
  function beginning(event: Extract<InboundEvent, { type: 'message' }>): SessionBeginning {
    try {
      return deps.beginWith?.(event) ?? {};
    } catch (error) {
      failed(error);
      return {};
    }
  }

  async function begin(
    asked: Asked,
    aliasId: string,
    key: string,
    event: Extract<InboundEvent, { type: 'message' }>,
  ): Promise<Session | undefined> {
    const { thread } = asked;
    const daily = windowOf(perDay, aliasId);
    if (!within(daily, limits().sessionsPerDay, DAY_MS)) {
      await overLimit(daily, 'sessionsPerDay', aliasId, asked);
      return undefined;
    }
    if (!within(connection, limits().connectionSessionsPerDay, DAY_MS)) {
      await overLimit(connection, 'connectionSessionsPerDay', aliasId, asked);
      return undefined;
    }
    if (host === undefined) {
      answered(asked, TEXT_LINES.unavailable);
      return undefined;
    }
    const contactId = await resolveContact(aliasId);
    let live: LiveConversation;
    try {
      live = await host.begin({
        channelSessionRef: `${thread.id}#${++sessionSeq}`,
        contact: { contactId, assurance: parts.identity.assurance },
        mode: 'message_only',
        ...beginning(event),
      });
    } catch (error) {
      if (!(error instanceof RecordingNotChosenError)) failed(error);
      note({ note: 'unavailable', contactId: aliasId });
      await oncePerDay(`unavailable\u0000${aliasId}`, asked, TEXT_LINES.unavailable, 'unavailable');
      return undefined;
    }
    const session: Session = {
      key,
      thread,
      live,
      contact: { contactId, assurance: parts.identity.assurance },
      aliasId,
      lastRef: asked.messageRef,
      queue: [],
      running: undefined,
      waitingForReply: false,
      idle: undefined,
      ended: undefined,
      endEvent: false,
      left: new AbortController(),
    };
    sessions.set(key, session);
    // A limit, the monitor or the operator may end the conversation between turns.
    live.signal.addEventListener('abort', () => {
      if (!session.running && !session.ended) void end(session, endedHow(session)).catch(() => {});
    });
    return session;
  }

  /** The answer to a message that is nothing but `link` or `unlink`, given outside the model; undefined for any other. */
  async function pairingLine(text: string, aliasId: string, asked: Asked): Promise<string | undefined> {
    const { pairing } = deps;
    const { kind, assurance, selfPairing } = parts.identity;
    if (pairing === undefined || !selfPairing) return undefined;
    const word = text.trim().toLowerCase();
    if (word === 'unlink') return pairing.unlink(aliasId);
    if (word !== 'link') return undefined;
    let more = 1;
    return pairing.link({ aliasId, kind, attested: assurance === 'carrier_attested' }, async (line) => {
      await deliver(asked, line, `pairing:${more++}`);
    });
  }

  const aliasOf = (author: ExternalAuthor) => deriveContactId(deps.salt, parts.identity.kind, author.id);

  async function take(event: InboundEvent): Promise<void> {
    if (event.type === 'left') {
      const session = sessions.get(`${event.thread.id}\u0000${aliasOf(event.author)}`);
      if (session === undefined) return;
      session.left.abort();
      // Not waited for: the record is written while the next message is taken.
      end(session, { by: 'caller_hung_up' }).catch(() => {});
      return;
    }
    const asked: Asked = {
      thread: event.thread,
      messageRef: event.messageRef,
      contactId:
        event.type !== 'message'
          ? ''
          : event.direct
            ? aliasOf(event.author)
            : groupContactId(deps.salt, parts, event.thread),
    };
    if (stop.signal.aborted) {
      if (event.type === 'message') answered(asked, TEXT_LINES.unavailable);
      return;
    }
    const refKey = `${event.thread.id}\u0000${event.messageRef}`;
    const known = refs.get(refKey);
    if (event.type !== 'message') {
      if (known === undefined) return;
      const sessionId = known.session.live.sessionId;
      if (known.state === 'answered') {
        note({ note: event.type === 'edited' ? 'edited_after_answer' : 'deleted_after_answer', sessionId });
      } else if (event.type === 'deleted') {
        const queue = known.session.queue;
        const at = queue.findIndex((p) => p.messageRef === event.messageRef);
        if (at >= 0) queue.splice(at, 1);
        refs.delete(refKey);
      }
      return;
    }

    // On record before anything else: what was heard outlives the conversation and this process.
    if (known === undefined)
      await deps.record
        ?.heard({ thread: event.thread, contactId: asked.contactId, ref: event.messageRef, at: at() })
        .catch(failed);

    if (!event.direct) {
      if (event.mention !== true) return note({ note: 'ignored_shared', threadId: event.thread.id });
      if (mentionTold.has(event.thread.id)) return answered(asked, TEXT_LINES.mention);
      mentionTold.set(event.thread.id, true);
      note({ note: 'mention_answered', threadId: event.thread.id });
      await deliver(asked, TEXT_LINES.mention, 'mention');
      return answered(asked, TEXT_LINES.mention);
    }

    const clean = cleanInbound(event.text);
    if (known !== undefined) {
      // An edit's new text: it replaces a queued message; an answered one stays as it was.
      if (known.state === 'queued') {
        const pending = known.session.queue.find((p) => p.messageRef === event.messageRef);
        if (pending !== undefined) Object.assign(pending, { text: clean.text, cut: clean.cut });
        note({ note: 'edit_replaced', sessionId: known.session.live.sessionId });
      }
      return;
    }
    if (clean.text.length === 0 && event.attachments <= 0) return answered(asked, TEXT_LINES.unavailable);

    const aliasId = aliasOf(event.author);
    const why = deps.observe?.(event);
    if (why !== undefined) return observed(event, asked, aliasId, clean.text, why);
    if (deps.audience() === 'operator_only') {
      note({ note: 'audience_refused', contactId: aliasId });
      return oncePerDay(`audience\u0000${aliasId}`, asked, TEXT_LINES.operatorOnly, 'operator_only');
    }
    const minute = windowOf(perMinute, aliasId);
    if (!within(minute, limits().messagesPerMinute, MINUTE_MS)) {
      return overLimit(minute, 'messagesPerMinute', aliasId, asked);
    }

    const line = event.attachments > 0 ? undefined : await pairingLine(clean.text, aliasId, asked);
    if (line !== undefined) {
      await deliver(asked, line, 'pairing:0');
      return answered(asked);
    }

    const key = `${event.thread.id}\u0000${aliasId}`;
    const session = sessions.get(key) ?? (await begin(asked, aliasId, key, event));
    if (session === undefined) return;
    session.lastRef = event.messageRef;
    if (clean.cut) note({ note: 'inbound_cut', sessionId: session.live.sessionId });
    session.queue.push({
      messageRef: event.messageRef,
      text: clean.text,
      cut: clean.cut,
      attachments: Math.max(0, Math.trunc(event.attachments)),
    });
    refs.set(refKey, { session, state: 'queued' });
    await keepWords(event, session, clean.text);
    tell(event, session);
    armIdle(session);
    pump(session);
  }

  /** The words of a message heard join its row, as far as the recording policy keeps them. */
  async function keepWords(event: Extract<InboundEvent, { type: 'message' }>, session: Session, text: string) {
    const { sessionId } = session.live;
    const words = session.live.keptWords?.({
      party: {
        sessionId,
        contact: session.contact,
        modality: 'text',
        parts: [{ type: 'text', text, origin: 'party' }],
      },
    });
    await deps.record
      ?.words({
        thread: event.thread,
        ref: event.messageRef,
        contactId: session.aliasId,
        sessionId,
        ...(words === undefined ? {} : { words }),
      })
      .catch(failed);
  }

  function tell(event: Extract<InboundEvent, { type: 'message' }>, session: Session): void {
    try {
      deps.taken?.(event, session.live.sessionId, session.contact.contactId);
    } catch (error) {
      failed(error);
    }
  }

  /**
   * A message only observed: kept in its thread's session as the other party's line, never answered.
   * Nothing is delivered on any path here, not even a fixed line: an observed thread is not ours.
   */
  async function observed(
    event: Extract<InboundEvent, { type: 'message' }>,
    asked: Asked,
    aliasId: string,
    text: string,
    why: ObserveReasonNote,
  ): Promise<void> {
    const key = `${event.thread.id}\u0000${aliasId}`;
    let session = sessions.get(key);
    if (session === undefined) {
      if (host === undefined || !within(connection, limits().connectionSessionsPerDay, DAY_MS)) return answered(asked);
      const contactId = await resolveContact(aliasId);
      const contact = { contactId, assurance: parts.identity.assurance };
      let live: LiveConversation;
      try {
        live = await host.begin({
          channelSessionRef: `${event.thread.id}#${++sessionSeq}`,
          contact,
          mode: 'message_only',
          ...beginning(event),
        });
      } catch (error) {
        if (!(error instanceof RecordingNotChosenError)) failed(error);
        note({ note: 'unavailable', contactId: aliasId });
        return answered(asked);
      }
      const opened: Session = {
        key,
        thread: event.thread,
        live,
        contact,
        aliasId,
        lastRef: event.messageRef,
        queue: [],
        running: undefined,
        waitingForReply: false,
        idle: undefined,
        ended: undefined,
        endEvent: false,
        left: new AbortController(),
      };
      session = opened;
      sessions.set(key, opened);
      live.signal.addEventListener('abort', () => {
        if (!opened.running && !opened.ended) void end(opened, endedHow(opened)).catch(() => {});
      });
    }
    refs.set(`${event.thread.id}\u0000${event.messageRef}`, { session, state: 'answered' });
    const sessionId = session.live.sessionId;
    await keepWords(event, session, text);
    try {
      session.live.noteExchange?.({
        party: {
          sessionId,
          contact: session.contact,
          modality: 'text',
          parts: text.length > 0 ? [{ type: 'text', text, origin: 'party' }] : [],
        },
      });
    } catch (error) {
      failed(error);
    }
    note({ note: 'observed', sessionId, why });
    tell(event, session);
    armIdle(session);
    answered(asked);
  }

  const sink = (event: InboundEvent): Promise<void> => {
    const taken = inbound.then(() => take(event));
    inbound = taken.catch(failed);
    return taken;
  };

  let draining: Promise<void> | undefined;
  /** Finishes every open session as the other party leaving, and stops listening. */
  function drain(): Promise<void> {
    draining ??= (async () => {
      stop.abort();
      await inbound;
      await Promise.allSettled([...sessions.values()].map((s) => end(s, { by: 'caller_hung_up' })));
    })();
    return draining;
  }

  let disposed: Promise<void> | undefined;

  return {
    traits: parts.traits,
    identity: parts.identity,
    limits: parts.limits,
    listen: parts.listen.bind(parts),
    deliver: parts.deliver.bind(parts),
    ...(parts.progress === undefined ? {} : { progress: parts.progress.bind(parts) }),
    ...(parts.notify === undefined ? {} : { notify: parts.notify.bind(parts) }),

    async run(onHost, signal) {
      host = onHost;
      if (signal.aborted || stop.signal.aborted) return drain();
      const onAbort = () => void drain();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        await parts.listen(sink, stop.signal).catch(failed);
        // The platform may stop reporting before the run ends; open sessions stay until it does.
        if (!stop.signal.aborted) {
          await new Promise<void>((resolve) => stop.signal.addEventListener('abort', () => resolve(), { once: true }));
        }
      } finally {
        signal.removeEventListener('abort', onAbort);
        await drain();
      }
    },

    async send(sessionId, text) {
      const session = [...sessions.values()].find((s) => s.live.sessionId === sessionId);
      if (session === undefined || session.ended) throw new Error(`no live text session ${sessionId}`);
      const split = splitReply(text, parts.limits.maxTextLength);
      for (const part of split.parts) {
        await pass(toSession(session), part, { purpose: 'operator' });
      }
      if (split.cut) note({ note: 'reply_cut', sessionId, parts: split.parts.length });
    },

    async sendReply({ id, thread, contactId, inReplyTo, text, automatic, seen }) {
      if (deps.gate === undefined) throw new StoppedError('Not sent: this channel has no check before sending.');
      await deps.gate.send(
        {
          purpose: 'reply',
          thread: thread.id,
          text,
          to: { contactIds: [contactId] },
          replyId: id,
          ...(inReplyTo === undefined ? {} : { answers: { ref: inReplyTo } }),
          ...(automatic === undefined ? {} : { automatic }),
          ...(seen === undefined ? {} : { seen }),
        },
        (permit) => parts.deliver(thread, text, permit, inReplyTo),
      );
      return { text };
    },

    dispose() {
      disposed ??= (async () => {
        await drain();
        await parts.dispose();
      })();
      return disposed;
    },

    resumeHeldReply(sessionId) {
      const session = [...sessions.values()].find((s) => s.live.sessionId === sessionId);
      if (session === undefined || session.ended) return;
      session.waitingForReply = false;
      armIdle(session);
      pump(session);
    },

    async settled() {
      for (;;) {
        const before = inbound;
        await before;
        if (work.size === 0 && before === inbound) return;
        await Promise.all(work);
      }
    },
  };
}
