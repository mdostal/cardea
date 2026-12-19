// Usage facts per conversation (PANT-2889, D8): how long the conversation was connected on its carrier
// or meeting service, how long speech-to-text listened, how many characters text-to-speech spoke and how
// many tokens the model took in and gave out, each under the adapter that did the work. Facts only:
// Cardea never prices them and has no plans; the operator or a wrapper product prices them from
// `usage.list`.
import { EVENT_ID_PATTERN, type EventData, type UsageCapability, type UsageUnit } from './types.js';

/** What the conversation engine counted for one conversation (`LiveConversation.usage`). */
export interface ConversationUsage {
  inputTokens: number;
  outputTokens: number;
  /** Characters of the lines an operator had spoken while holding the conversation. */
  operatorChars: number;
}

/**
 * The adapters that listen and speak on a path, for its conversations' usage. An absent one does no
 * separate work there: a speech-to-speech model hears the caller itself, so its path has no `stt`.
 */
export interface SpeechAdapters {
  stt?: string;
  tts?: string;
}

/** One usage amount, as the event carries it and the store keeps it. */
export interface UsageItem {
  capability: UsageCapability;
  adapterId: string;
  unit: UsageUnit;
  amount: number;
}

/** What a finished conversation's usage is built from. */
export interface UsageInput {
  channel: { id: string; kind: 'message' | 'live' };
  /** Who listened and who spoke; nothing is counted for speech without it. */
  speech?: SpeechAdapters;
  /** The model that answered. */
  modelId?: string;
  /** How long the conversation was connected, in milliseconds. */
  connectedMs: number;
  /** The engine's counts; absent for a host without an engine behind it. */
  engine?: ConversationUsage;
  /**
   * Characters of the lines given to the speech adapter besides the operator's: the opening line, the
   * model's replies and the engine's own lines (apology, refusal, limit, handoff).
   */
  spokenChars: number;
}

const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
const known = (id: string | undefined): id is string =>
  id !== undefined && id !== 'unknown' && EVENT_ID_PATTERN.test(id);

/**
 * The usage items of one conversation. A typed conversation has no carrier or speech. Streaming STT
 * listens for as long as the conversation is connected.
 */
export function usageItems(input: UsageInput): EventData<'usage.recorded'>['items'] {
  const items: UsageItem[] = [];
  const add = (capability: UsageCapability, adapterId: string, unit: UsageUnit, amount: number) =>
    items.push({ capability, adapterId, unit, amount: whole(amount) });
  const live = input.channel.kind === 'live';
  if (live && known(input.channel.id)) add('carrier', input.channel.id, 'ms', input.connectedMs);
  const { stt, tts } = input.speech ?? {};
  if (live && known(stt)) add('stt', stt, 'ms', input.connectedMs);
  if (live && known(tts)) add('tts', tts, 'chars', input.spokenChars + (input.engine?.operatorChars ?? 0));
  if (input.engine !== undefined) {
    const model = known(input.modelId) ? input.modelId : 'unknown';
    add('model', model, 'input_tokens', input.engine.inputTokens);
    add('model', model, 'output_tokens', input.engine.outputTokens);
  }
  return items;
}
