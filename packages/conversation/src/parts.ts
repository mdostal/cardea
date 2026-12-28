// Origin-tagged parts for content that is not the other party's (B4.33). A
// tool result or a memory value is data with its origin attached; it can
// never become a party part in a Turn or a rule in `TrustedRules`.
import type { ContentPart } from './turn.js';

/** A text part from a tool result. */
export type ToolPart = Extract<ContentPart, { type: 'text' }> & { origin: 'tool' };
/** A text part from a memory value. */
export type MemoryPart = Extract<ContentPart, { type: 'text' }> & { origin: 'memory' };
/** A text part from the background brain (PANT-2904): a thought, its question or what it found. */
export type BrainPart = Extract<ContentPart, { type: 'text' }> & { origin: 'brain' };

function textOf(value: string, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`${what} must be text`);
  return value;
}

/** Wraps a tool result as an `origin: "tool"` part. */
export function toolPart(result: string): ToolPart {
  return Object.freeze({ type: 'text', text: textOf(result, 'a tool result'), origin: 'tool' });
}

/** Wraps a memory value as an `origin: "memory"` part. */
export function memoryPart(value: string): MemoryPart {
  return Object.freeze({ type: 'text', text: textOf(value, 'a memory value'), origin: 'memory' });
}

/** Wraps a thought of the background brain as an `origin: "brain"` part. */
export function brainPart(value: string): BrainPart {
  return Object.freeze({ type: 'text', text: textOf(value, 'a thought'), origin: 'brain' });
}
