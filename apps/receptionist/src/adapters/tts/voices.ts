// The voices a speech adapter documents (PANT-2918). A `tts` adapter with a fixed, documented list of
// voices offers `voices()` on its descriptor. The voice sampler, its operations and the operator UI read
// the list from there and never keep one of their own. An adapter whose voices are open has no list.
import type { AdapterDescriptor } from '@cardea/conversation';

/** One voice of a speech provider: its name as the provider takes it, and a short note on how it sounds. */
export interface TtsVoice {
  readonly name: string;
  /** The provider's own short description, where it documents one. */
  readonly description?: string;
}

/** What a `tts` descriptor offers when its provider documents a fixed list of voices. */
export interface TtsVoiceList {
  voices(): readonly TtsVoice[];
}

/** The documented voices of a `tts` adapter, or `undefined` when it is not one or has no fixed list. */
export function voicesOf(descriptor: AdapterDescriptor<string> | undefined): readonly TtsVoice[] | undefined {
  if (descriptor?.capability !== 'tts') return undefined;
  const list = (descriptor as Partial<TtsVoiceList>).voices;
  return typeof list === 'function' ? list.call(descriptor) : undefined;
}

/** What a `tts` descriptor may say about its price: US dollars for a minute of speech, 0 when it is free. */
export interface TtsCost {
  usdPerMinute: number;
}

/** About what a minute of speech costs with a `tts` adapter, or `undefined` when it does not say (PANT-3532). */
export function speechCostOf(descriptor: AdapterDescriptor<string> | undefined): number | undefined {
  if (descriptor?.capability !== 'tts') return undefined;
  const cost = (descriptor as Partial<TtsCost>).usdPerMinute;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}
