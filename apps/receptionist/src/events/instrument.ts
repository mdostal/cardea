// The emitting decorators (ui-event-model): one per seam, so no engine file
// and no adapter changes (D30, D32). Each publishes synchronously through
// `emitSafely` and never awaits the bus, so a subscriber cannot slow a turn,
// and a bad event is dropped rather than failing a call.
//
// Text rule: every piece of free text goes through `untrustedText` into the
// event's `untrusted` field. A forward target's number is never read: the
// channel decorator publishes the target id only.
import type {
  Clock,
  ContactRef,
  ContentPart,
  ConversationOutcome,
  ExchangedLine,
  GuardVerdict,
  RecordingControl,
  ReplyEvent,
  Turn,
} from '@cardea/conversation';
import { tapRealtime } from '../channels/realtime-taps.js';
import type {
  CallOutcome,
  ConversationHost,
  EndHow,
  LiveChannelAdapter,
  LiveConversation,
  OutcomeSink,
  RuntimeEvent,
} from '../contracts/index.js';
import { type ConversationEventBus, emitSafely } from './bus.js';
import { EVENT_ID_PATTERN, type EventData, type SESSION_CONTROLS, type SessionRef, untrustedText } from './types.js';
import { type SpeechAdapters, usageItems } from './usage.js';

/** What the host decorator knows about the receptionist and channel it serves. */
export interface HostEventMeta {
  scopeId: string;
  channel: SessionRef['channel'];
  clock: Clock;
  runtimeId?: string;
  modelId?: string;
  rulesHash?: string;
  controls?: readonly (typeof SESSION_CONTROLS)[number][];
  /** How the session is recorded as it starts. */
  recording?: 'audio' | 'transcript_only';
  /**
   * The adapters that listen and speak for a session (PANT-2889), for its usage record; asked once as
   * the session begins. Without it, no speech is counted.
   */
  speech?(assistant?: string): SpeechAdapters | Promise<SpeechAdapters>;
  /** What is only known once the host built the session (its model, its rules); wins over the fields above. */
  session?(sessionId: string, mode: 'screen' | 'message_only'): SessionEventMeta;
  /**
   * The line the caller hears before saying anything, given the host's own; `undefined` when the
   * channel says none. Without it, no opening line is published. `contact` is the caller the line is for.
   */
  opening?(
    line: string,
    mode: 'screen' | 'message_only',
    contact?: ContactRef,
  ): string | undefined | Promise<string | undefined>;
  /** What to publish of a turn in place of its own text: the keys of a pairing code, covered. */
  covered?(sessionId: string, turn: Turn): string | undefined;
}

/** The per-session part of `HostEventMeta`. */
export type SessionEventMeta = Pick<HostEventMeta, 'modelId' | 'rulesHash' | 'controls' | 'recording'>;

/** The decorated host's `begin` also takes the caller label as the channel gives it (untrusted). */
export type BeginInit = Parameters<ConversationHost['begin']>[0] & { callerLabel?: string };

export interface EventingHost extends ConversationHost {
  begin(init: BeginInit): Promise<LiveConversation>;
}

/** An id the event schema would refuse is left out: the session must still show as live without it. */
const idOrNothing = (id: string | undefined) => (id !== undefined && EVENT_ID_PATTERN.test(id) ? id : undefined);

const textOf = (parts: readonly ContentPart[]): string =>
  parts.map((part) => (part.type === 'text' ? part.text : part.type === 'dtmf' ? part.digits : '')).join('');

function actionData(outcome: ConversationOutcome): EventData<'action.decided'> {
  const { action, cause } = outcome;
  if (action.type === 'forward') return { action: 'forward', targetId: action.targetId, cause };
  if (action.type === 'end') return { action: 'end', endReason: action.reason, cause };
  return { action: 'take_message', cause };
}

function endedData(outcome: CallOutcome | undefined, how: EndHow, durationMs: number, turns: number) {
  // The channel reports an operator's end like any other; the outcome says whose it was.
  const operator = outcome?.kind === 'ended' && outcome.why === 'operator_ended';
  const base = { endedBy: operator ? ('operator_ended' as const) : how.by, durationMs, turns };
  if (!outcome) return { ...base, outcome: 'ended' as const };
  switch (outcome.kind) {
    case 'forwarded':
      return { ...base, outcome: outcome.kind, targetId: outcome.targetId, reached: outcome.reached };
    case 'message_taken':
      return { ...base, outcome: outcome.kind, messageId: outcome.messageId, why: outcome.why };
    default:
      return { ...base, outcome: outcome.kind, why: outcome.why };
  }
}

/** What the conversation's usage record is built from, besides what the engine counted (PANT-2889). */
interface UsageContext {
  modelId?: string;
  speech: SpeechAdapters;
  openingChars: number;
}

function instrumentConversation(
  inner: LiveConversation,
  bus: ConversationEventBus,
  ref: SessionRef,
  clock: Clock,
  covered: HostEventMeta['covered'],
  usage: UsageContext,
): LiveConversation {
  const startedAt = clock.now();
  let turns = 0;
  let actionPublished = false;
  let lastVerdict: string | undefined;
  let ended = false;
  // Characters handed to the speech adapter (PANT-2889): every line the caller hears in a voice, not
  // only the model's replies. A speech-to-speech model's own replies are in its tokens instead. An
  // operator's lines go to the host past this decorator (takeover wraps the host inside it), so the
  // host counts those.
  let spokenChars = usage.openingChars;

  const publishAction = (outcome: ConversationOutcome | undefined) => {
    if (!outcome || actionPublished) return;
    actionPublished = true;
    emitSafely(bus, { ...ref, type: 'action.decided', data: actionData(outcome) });
  };

  async function* handler(turn: Turn, signal: AbortSignal): AsyncIterable<ReplyEvent> {
    const index = ++turns;
    emitSafely(bus, {
      ...ref,
      type: 'turn.heard',
      data: { turn: index, modality: turn.modality },
      untrusted: { text: untrustedText(covered?.(ref.sessionId, turn) ?? textOf(turn.parts), 'party') },
    });
    for await (const event of inner.handler(turn, signal)) {
      if (event.type === 'reply') {
        const text = textOf(event.reply.parts);
        spokenChars += text.length;
        emitSafely(bus, {
          ...ref,
          type: 'reply.spoken',
          data: { turn: index, by: 'model' },
          untrusted: { text: untrustedText(text, 'assistant') },
        });
      } else if (event.type === 'end') {
        publishAction(inner.outcome());
      }
      yield event;
    }
    publishAction(inner.outcome());
  }

  /** A fixed line said outside a turn. */
  let closed = false;
  const spoke = (text: string) => {
    spokenChars += text.length;
    emitSafely(bus, {
      ...ref,
      type: 'reply.spoken',
      data: { turn: turns, by: 'model' },
      untrusted: { text: untrustedText(text, 'assistant') },
    });
  };

  const publishEnded = (data: EventData<'session.ended'>) => {
    publishAction(inner.outcome());
    if (ended) return;
    ended = true;
    emitSafely(bus, { ...ref, type: 'session.ended', data });
  };
  const elapsed = () => Math.max(0, clock.now() - startedAt);
  const publishUsage = () => {
    const engine = inner.usage?.();
    const items = usageItems({
      channel: ref.channel,
      speech: usage.speech,
      ...(usage.modelId === undefined ? {} : { modelId: usage.modelId }),
      connectedMs: elapsed(),
      ...(engine === undefined ? {} : { engine }),
      spokenChars,
    });
    emitSafely(bus, { ...ref, type: 'usage.recorded', data: { items } });
  };

  // A speech-to-speech session never calls its handler: the same events come from its governor (PANT-2921).
  const realtime =
    inner.realtime === undefined
      ? undefined
      : tapRealtime(inner.realtime, {
          heard(turn) {
            const index = ++turns;
            emitSafely(bus, {
              ...ref,
              type: 'turn.heard',
              data: { turn: index, modality: turn.modality },
              untrusted: { text: untrustedText(covered?.(ref.sessionId, turn) ?? textOf(turn.parts), 'party') },
            });
          },
          spoke(text, by) {
            // A fixed line (a refusal, a function's line) is said by the TTS voice, not by the model.
            if (by === 'fixed') spokenChars += text.length;
            emitSafely(bus, {
              ...ref,
              type: 'reply.spoken',
              data: { turn: turns, by: 'model' },
              untrusted: { text: untrustedText(text, 'assistant') },
            });
            publishAction(inner.outcome());
          },
        });

  return {
    // Everything this decorator does not act on (the opening line, the contact, the mode) passes through.
    ...inner,
    ...(realtime === undefined ? {} : { realtime }),
    get sessionId() {
      return inner.sessionId;
    },
    get signal() {
      return inner.signal;
    },
    handler,
    // A party line nobody answers (an observed message, PANT-2937) is heard all the same. One that went
    // through `handler` first (`counted`) was published there.
    ...(inner.noteExchange === undefined
      ? {}
      : {
          noteExchange(line: ExchangedLine) {
            if ('party' in line && line.counted !== true) {
              emitSafely(bus, {
                ...ref,
                type: 'turn.heard',
                data: { turn: ++turns, modality: line.party.modality },
                untrusted: {
                  text: untrustedText(covered?.(ref.sessionId, line.party) ?? textOf(line.party.parts), 'party'),
                },
              });
            }
            return inner.noteExchange?.(line);
          },
        }),
    tick() {
      const verdict: GuardVerdict | undefined = inner.tick();
      const key = verdict && verdict.verdict !== 'allow' ? `${verdict.verdict}:${verdict.reason}` : undefined;
      if (verdict && key && key !== lastVerdict) {
        emitSafely(bus, {
          ...ref,
          type: 'guard.verdict',
          data: { verdict: verdict.verdict, reason: verdict.reason, turn: turns },
        });
      }
      lastVerdict = key;
      // Ended between turns: its closing line was in no reply, so it is published here (PANT-4143).
      const closing = verdict === undefined ? undefined : inner.outcome()?.finalLine;
      if (closing !== undefined && !closed) {
        closed = true;
        spoke(closing);
      }
      return verdict;
    },
    ...(inner.quietLine === undefined
      ? {}
      : {
          quietLine() {
            const line = inner.quietLine?.();
            if (line !== undefined) spoke(line);
            return line;
          },
        }),
    outcome() {
      const outcome = inner.outcome();
      publishAction(outcome);
      return outcome;
    },
    async finish(how) {
      let result: CallOutcome | undefined;
      try {
        result = await inner.finish(how);
        return result;
      } finally {
        // A finished conversation's usage goes with its record, ahead of `session.ended` (PANT-2889, D8).
        if (result !== undefined && !ended) publishUsage();
        publishEnded(endedData(result, inner.endedAs?.() ?? how, elapsed(), turns));
      }
    },
    // Not finished, so there is no call record of its own: only the live view is told it is over.
    discard(how = { by: 'engine' }) {
      inner.discard?.(how);
      const base = { endedBy: how.by, durationMs: elapsed(), turns };
      if (how.by === 'operator_ended') publishEnded({ ...base, outcome: 'ended', why: 'operator_ended' });
      else if (inner.outcome()?.action.type !== 'take_message') publishEnded({ ...base, outcome: 'ended' });
      else publishEnded({ ...base, outcome: 'message_taken', why: 'forward_failed' });
    },
  };
}

/** The session's speech adapters; none when they cannot be told, since a usage record never fails a call. */
async function speechOf(meta: HostEventMeta, assistant?: string): Promise<SpeechAdapters> {
  try {
    return (await meta.speech?.(assistant)) ?? {};
  } catch {
    return {};
  }
}

/** Wraps `ConversationHost.begin` and the `LiveConversation` it returns. */
export function withEvents(host: ConversationHost, bus: ConversationEventBus, meta: HostEventMeta): EventingHost {
  return {
    async begin(init) {
      // The listed name (PANT-3641) is for the operator's view only: the conversation never gets it.
      // Nor the two numbers of a call (PANT-3747): they are for the stored record and are in no event either. Code on
      // the host's side keeps the caller's own number for a message they want returned to it (PANT-4152).
      const { callerLabel, listedName, ends, ...rest } = init;
      const conversation = await host.begin(ends === undefined ? rest : { ...rest, callingFrom: ends.from });
      const ref: SessionRef = { scopeId: meta.scopeId, sessionId: conversation.sessionId, channel: meta.channel };
      const contact: ContactRef = init.contact;
      const mode = init.mode ?? 'screen';
      const known = { ...meta, ...meta.session?.(conversation.sessionId, mode) };
      emitSafely(bus, {
        ...ref,
        type: 'session.started',
        data: {
          contactId: contact.contactId,
          assurance: contact.assurance,
          mode,
          runtimeId: idOrNothing(known.runtimeId),
          modelId: idOrNothing(known.modelId),
          rulesHash: known.rulesHash,
          ...(known.recording === undefined ? {} : { recording: known.recording }),
          controls: [...(known.controls ?? [])],
          // Told apart from a carrier-vouched call (PANT-3005): the operator vouched at the terminal.
          ...(init.vouchedBy === 'terminal' ? { vouchedBy: 'terminal' as const } : {}),
          // What the phone network said about the calling number (PANT-3622), for the live view.
          ...(init.numberCheck === undefined ? {} : { numberCheck: init.numberCheck }),
        },
        untrusted:
          callerLabel === undefined && listedName === undefined
            ? undefined
            : {
                ...(callerLabel === undefined ? {} : { caller: untrustedText(callerLabel, 'party') }),
                ...(listedName === undefined ? {} : { listedAs: untrustedText(listedName, 'carrier') }),
              },
      });
      const line = conversation.openingLine;
      const opening = line === undefined ? undefined : await meta.opening?.(line, mode, contact);
      // Turn 0: said before the caller's first turn.
      if (opening !== undefined) {
        emitSafely(bus, {
          ...ref,
          type: 'reply.spoken',
          data: { turn: 0, by: 'model' },
          untrusted: { text: untrustedText(opening, 'assistant') },
        });
      }
      return instrumentConversation(conversation, bus, ref, meta.clock, meta.covered, {
        ...(known.modelId === undefined ? {} : { modelId: known.modelId }),
        speech: await speechOf(meta, conversation.answeringAssistant),
        openingChars: opening?.length ?? 0,
      });
    },
  };
}

/**
 * Wraps `LiveChannelAdapter.forward`: `forward.attempted` before, and
 * `forward.result` after (`failed` when the channel threw). The target's
 * number is never read. Every other member passes through unchanged.
 */
export function withForwardEvents<A extends LiveChannelAdapter>(adapter: A, bus: ConversationEventBus): A {
  const forward: LiveChannelAdapter['forward'] = async (sessionId, target, mode) => {
    const ref = bus.session(sessionId);
    if (ref) emitSafely(bus, { ...ref, type: 'forward.attempted', data: { targetId: target.id, mode, by: 'model' } });
    try {
      const result = await adapter.forward(sessionId, target, mode);
      if (ref) {
        emitSafely(bus, {
          ...ref,
          type: 'forward.result',
          data: { targetId: target.id, mode: result.mode, reached: result.reached, failed: false },
        });
      }
      return result;
    } catch (err) {
      if (ref) {
        emitSafely(bus, {
          ...ref,
          type: 'forward.result',
          data: { targetId: target.id, mode, reached: 'unknown', failed: true },
        });
      }
      throw err;
    }
  };
  return new Proxy(adapter, {
    get: (obj, key) => (key === 'forward' ? forward : Reflect.get(obj, key, obj)),
  });
}

/**
 * The `onEvent` a voice runtime is attached with: each `RuntimeEvent` maps to
 * one `runtime.signal`, then goes to `next`. `ref` is the session's ref or id.
 */
export function runtimeEventSink(
  bus: ConversationEventBus,
  ref: SessionRef | string,
  next?: (e: RuntimeEvent) => void,
): (e: RuntimeEvent) => void {
  return (e) => {
    const session = typeof ref === 'string' ? bus.session(ref) : ref;
    if (session) {
      switch (e.type) {
        case 'speech':
          emitSafely(bus, {
            ...session,
            type: 'runtime.signal',
            data: {
              signal: e.speaker === 'none' ? 'silence' : e.speaker === 'agent' ? 'agent_speaking' : 'caller_speaking',
            },
          });
          break;
        case 'first_audio':
          emitSafely(bus, { ...session, type: 'runtime.signal', data: { signal: e.type, ms: Math.max(0, e.atMs) } });
          break;
        case 'barge_in':
          emitSafely(bus, {
            ...session,
            type: 'runtime.signal',
            data: { signal: e.type },
            untrusted: e.heardText === undefined ? undefined : { heard: untrustedText(e.heardText, 'party') },
          });
          break;
        case 'silence':
          emitSafely(bus, { ...session, type: 'runtime.signal', data: { signal: e.type, ms: Math.max(0, e.ms) } });
          break;
        case 'ended':
          emitSafely(bus, { ...session, type: 'runtime.signal', data: { signal: e.type, endedBy: e.by } });
          break;
      }
    }
    next?.(e);
  };
}

/** A recording control whose `stop` also says why; the reason defaults to the caller's request. */
export interface EventingRecordingControl extends RecordingControl {
  stop(sessionId: string, reason?: 'caller_request' | 'operator'): Promise<void>;
}

/** The steps of a forward that does not pass through `LiveChannelAdapter.forward`: the phone's own dial, or a simulated one. */
export interface ForwardReports {
  attempted(sessionId: string, targetId: string, by: 'model' | 'operator', mode?: 'cold' | 'simulated'): void;
  result(sessionId: string, targetId: string, reached: 'yes' | 'no' | 'unknown', mode?: 'cold' | 'simulated'): void;
}

/** Publishes those steps: ids and closed words only, for a session the bus knows as live. */
export function forwardReports(bus: ConversationEventBus): ForwardReports {
  return {
    attempted(sessionId, targetId, by, mode = 'cold') {
      const ref = bus.session(sessionId);
      if (ref) emitSafely(bus, { ...ref, type: 'forward.attempted', data: { targetId, mode, by } });
    },
    result(sessionId, targetId, reached, mode = 'cold') {
      const ref = bus.session(sessionId);
      if (ref) emitSafely(bus, { ...ref, type: 'forward.result', data: { targetId, mode, reached, failed: false } });
    },
  };
}

/** Publishes a recording change that already took effect (`RecordingControlDeps.onChange`). */
export function recordingReports(bus: ConversationEventBus) {
  return (change: { sessionId: string } & EventData<'recording.state'>): void => {
    const { sessionId, from, to, reason } = change;
    const ref = bus.session(sessionId);
    if (ref) emitSafely(bus, { ...ref, type: 'recording.state', data: { from, to, reason } });
  };
}

/** Wraps the recording stop control: `recording.state` once the stop took effect. */
export function withRecordingEvents(control: RecordingControl, bus: ConversationEventBus): EventingRecordingControl {
  const stop = async (sessionId: string, reason: 'caller_request' | 'operator' = 'caller_request') => {
    await control.stop(sessionId);
    const ref = bus.session(sessionId);
    if (ref) emitSafely(bus, { ...ref, type: 'recording.state', data: { from: 'recording', to: 'stopped', reason } });
  };
  return new Proxy(control, {
    get: (obj, key) => (key === 'stop' ? stop : Reflect.get(obj, key, obj)),
  }) as EventingRecordingControl;
}

/** Wraps the `OutcomeSink`: `message.taken` once a message record was written, its caller fields as untrusted text. */
export function outcomeEvents<S extends OutcomeSink>(sink: S, bus: ConversationEventBus): S {
  const record: OutcomeSink['record'] = async (entry) => {
    await sink.record(entry);
    const { outcome, message } = entry;
    const ref = bus.session(entry.sessionId);
    if (!ref || !message) return;
    // A call that broke, or that the operator ended, may have a message beside its end (PANT-4295).
    const why = outcome.kind === 'message_taken' ? outcome.why : ('operator_unavailable' as const);
    const fields = {
      callerName: message.callerName,
      callbackNumber: entry.lineNumber ? undefined : message.callbackNumber,
      reason: message.reason,
      note: message.note,
    };
    const untrusted: Record<string, ReturnType<typeof untrustedText>> = {
      summary: untrustedText(message.summary, 'summary'),
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) untrusted[key] = untrustedText(value, 'party');
    }
    emitSafely(bus, { ...ref, type: 'message.taken', data: { messageId: message.id, why }, untrusted });
  };
  return new Proxy(sink, {
    get: (obj, key) => (key === 'record' ? record : Reflect.get(obj, key, obj)),
  });
}
