// The engine as the LiveKit pipeline's LLM node (s1-livekit-runtime). The
// agent worker overrides the framework's `llmNode` and hands each final
// transcript here; the engine is the brain and the pipeline never calls a
// model itself. Pure: no LiveKit import (the boundary test checks it).
//
// Trust boundary: every transcript is the caller's speech, so it becomes an
// `origin: "party"` part whatever it says.
import { type ContactRef, type ContentPart, runTurnWithSession, type Turn } from '@cardea/conversation';
import { type EndHow, type LiveConversation, NEVER_SILENT_LINES } from '../../../contracts/index.js';

/** What the node yields: a reply to speak, or the signal that the session is over (after its closing line). */
export type BridgeChunk =
  { type: 'text'; text: string } | { type: 'finish'; by: 'engine' | 'error'; reasonCode: string; how: EndHow };

export interface EngineLlmNodeOptions {
  phone?: boolean;
  contact: ContactRef;
  /** The operator's label for a forward target id; a forward here is simulated and speaks it. */
  labelOf?(targetId: string): string | undefined;
}

/** Runs one caller transcript through the engine. `signal` aborts the turn when the caller talks over it. */
export type EngineLlmNode = (transcript: string, signal?: AbortSignal) => AsyncIterable<BridgeChunk>;

/** What the receptionist says instead of transferring: the local runtime has no phone line to dial. */
export function simulatedForwardLine(label: string | undefined): string {
  const who = label?.trim() ? label.trim() : 'the right person';
  return `I would connect you to ${who} now. This is a local test, so no call is placed.`;
}

function spokenText(parts: readonly ContentPart[]): string {
  return parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
    .trim();
}

export function createEngineLlmNode(conversation: LiveConversation, opts: EngineLlmNodeOptions): EngineLlmNode {
  const ctx = { sessionId: conversation.sessionId, signal: conversation.signal };

  const closing = (): BridgeChunk[] => {
    const outcome = conversation.outcome();
    const reasonCode = outcome ? `${outcome.cause}:${outcome.action.type}` : 'engine_ended';
    if (!opts.phone && outcome?.action.type === 'forward') {
      const targetId = outcome.action.targetId;
      return [
        { type: 'text', text: simulatedForwardLine(opts.labelOf?.(targetId)) },
        {
          type: 'finish',
          by: 'engine',
          reasonCode,
          how: { by: 'forward_result', result: { targetId, mode: 'simulated', reached: 'unknown' } },
        },
      ];
    }
    return [{ type: 'finish', by: 'engine', reasonCode, how: { by: 'engine' } }];
  };

  return async function* engineLlmNode(transcript, signal) {
    const text = transcript.trim();
    if (text === '' || conversation.signal.aborted) return;
    const abort = signal ?? new AbortController().signal;
    const turn: Turn = Object.freeze({
      sessionId: conversation.sessionId,
      contact: opts.contact,
      modality: 'text',
      parts: Object.freeze([{ type: 'text', text, origin: 'party' } as const]),
    });
    let engineEnded = false;
    let spoke = false;
    let blank = false;
    try {
      for await (const event of runTurnWithSession(conversation.handler, turn, ctx, abort)) {
        if (abort.aborted) return;
        if (event.type === 'reply') {
          const said = spokenText(event.reply.parts);
          if (said) {
            spoke = true;
            yield { type: 'text', text: said };
          } else {
            blank = true;
          }
        } else if (event.type === 'end') {
          engineEnded = true;
        }
      }
    } catch {
      // The call does not just drop (PANT-2780): the caller is told before the hang-up.
      yield { type: 'text', text: NEVER_SILENT_LINES.failure };
      yield { type: 'finish', by: 'error', reasonCode: 'turn_failed', how: { by: 'engine' } };
      return;
    }
    // An interrupted turn says nothing more; the caller has moved on.
    if (abort.aborted) return;
    const ending = engineEnded || conversation.signal.aborted;
    // A call never ends, and a blank reply never passes, without words (PANT-2780). A forward speaks its own
    // line below; a turn with no reply at all stays quiet (the operator holds the call, or a filter took it).
    if (!spoke && ending && conversation.outcome()?.action.type !== 'forward')
      yield {
        type: 'text',
        text: conversation.outcome()?.finalLine ?? conversation.farewell ?? NEVER_SILENT_LINES.farewell,
      };
    else if (!spoke && !ending && blank) yield { type: 'text', text: NEVER_SILENT_LINES.empty };
    if (ending) yield* closing();
  };
}
