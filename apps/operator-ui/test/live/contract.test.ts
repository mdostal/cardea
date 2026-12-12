// @vitest-environment node
// The panel against the server's event model: the recorded calls parse with the server's schema, the
// types the reducer reads are server event types, and every server code the panel words has a phrase.
import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_EVENT_TYPES,
  type ConversationEventType,
  ConversationEventSchema,
  EVENT_SCHEMAS,
} from '../../../receptionist/src/events/types.ts';
import { HANDLED_TYPES, type HandledType } from '../../src/live/reduce';
import { ACTIONS, REASONS, VERDICTS } from '../../src/live/text';
import { RAW_FIT_FORWARD, RAW_NO_FIT_MESSAGE } from '../support/recorded';

// Compile-time: a handled type that is not a server type fails `npm run typecheck`.
type Subset<A, B> = [A] extends [B] ? true : false;
const handledAreServerTypes: Subset<HandledType, ConversationEventType> = true;

function options(schema: unknown): string[] {
  const values = (schema as { options?: unknown; unwrap?: () => unknown }).options;
  if (Array.isArray(values)) return values as string[];
  const inner = (schema as { unwrap?: () => unknown }).unwrap?.();
  return inner ? options(inner) : [];
}

const field = (type: ConversationEventType, name: string) =>
  options((EVENT_SCHEMAS[type].data as unknown as { shape: Record<string, unknown> }).shape[name]);

describe('live panel contract', () => {
  it('recorded calls parse with the server schema', () => {
    for (const [name, events] of Object.entries({ RAW_NO_FIT_MESSAGE, RAW_FIT_FORWARD })) {
      expect(events.length, name).toBeGreaterThan(5);
      for (const event of events) {
        const parsed = ConversationEventSchema.safeParse(event);
        expect(parsed.success, `${name}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
      }
    }
  });

  it('handled types are server event types', () => {
    expect(handledAreServerTypes).toBe(true);
    for (const type of HANDLED_TYPES) expect(CONVERSATION_EVENT_TYPES).toContain(type);
  });

  it('every server code the panel shows has words', () => {
    const reasons = [
      ...field('action.decided', 'endReason'),
      ...field('action.decided', 'cause').filter((cause) => cause !== 'decision'),
      ...field('guard.verdict', 'reason'),
      ...field('message.taken', 'why'),
      ...field('session.ended', 'why'),
      ...field('recording.state', 'reason'),
    ];
    expect(reasons.length).toBeGreaterThan(20);
    expect(reasons.filter((code) => !(code in REASONS))).toEqual([]);
    expect(field('action.decided', 'action').filter((code) => !(code in ACTIONS))).toEqual([]);
    const verdicts = field('guard.verdict', 'verdict').filter((code) => code !== 'allow');
    expect(verdicts.filter((code) => !(code in VERDICTS))).toEqual([]);
  });
});
