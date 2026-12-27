// The voices of a speech adapter (PANT-2918, PANT-3533). A `tts` adapter with a documented list of voices
// offers `voices()` on its descriptor; one whose provider can list the account's own voices (cloned ones
// included) also offers `accountVoices()`. The voice sampler, its operations and the operator UI read the
// lists from there and never keep one of their own. An adapter whose voices are open has neither, and a
// voice id that is in no list can always be typed.
//
// An account list is text from outside: the provider and whoever named a voice wrote it. It is returned
// to API and MCP clients as marked data (`character.voices`), never as instructions.
import type { AdapterDescriptor, Scope } from '@cardea/conversation';

/** One voice of a speech provider: its id as the provider takes it, and what the provider says about it. */
export interface TtsVoice {
  /** The id the provider takes in a request: a name such as `alloy`, or an opaque id. */
  readonly name: string;
  /** What a person calls the voice, where it differs from the id. */
  readonly label?: string;
  /** The provider's own short description, where it documents one. */
  readonly description?: string;
  /** The language or accent, as the provider writes it (`en`, `en-GB`, `American`). */
  readonly language?: string;
  /** Short words such as gender, age or use (`feminine`, `calm`, `cloned`). */
  readonly tags?: readonly string[];
  /** An https address of a short recording, where the provider gives one. */
  readonly preview?: string;
}

/** The most voices one account list carries; a provider's library can hold thousands. */
export const ACCOUNT_VOICES_CAP = 100;

/** How long an account list may take before the documented list is shown instead. */
export const ACCOUNT_VOICES_TIMEOUT_MS = 8000;

/** What a `tts` descriptor offers when its provider documents voices or can list an account's. */
export interface TtsVoiceList {
  voices(): readonly TtsVoice[];
  /**
   * The voices of the account the key belongs to, from the provider, at most `ACCOUNT_VOICES_CAP`.
   * `settings` are the receptionist's settings for this adapter (an address, for a local server).
   * Throws on any failure; the caller then shows `voices()`.
   */
  accountVoices?(scope: Scope, settings: unknown, signal: AbortSignal): Promise<readonly TtsVoice[]>;
}

/** The documented voices of a `tts` adapter, or `undefined` when it is not one or has no list at all. */
export function voicesOf(descriptor: AdapterDescriptor<string> | undefined): readonly TtsVoice[] | undefined {
  if (descriptor?.capability !== 'tts') return undefined;
  const list = (descriptor as Partial<TtsVoiceList>).voices;
  return typeof list === 'function' ? list.call(descriptor) : undefined;
}

/** True when a `tts` adapter can ask its provider for the account's own voices. */
export function listsAccountVoices(
  descriptor: AdapterDescriptor<string> | undefined,
): descriptor is AdapterDescriptor<string> & Required<Pick<TtsVoiceList, 'accountVoices'>> {
  return descriptor?.capability === 'tts' && typeof (descriptor as Partial<TtsVoiceList>).accountVoices === 'function';
}

// Reading a provider's answer. Every field is checked and capped; anything else is dropped.

const cap = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  // One line, no control characters: the text is shown in a list, never run.
  const line = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line === '' ? undefined : line.slice(0, max);
};

/** A voice id a request can carry: letters, digits and a few marks, at most 64. */
const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,63}$/;

/** An https preview address, or nothing. */
function previewOf(value: unknown): string | undefined {
  const text = cap(value, 500);
  if (text === undefined) return undefined;
  try {
    return new URL(text).protocol === 'https:' ? text : undefined;
  } catch {
    return undefined;
  }
}

export interface RawVoice {
  id: unknown;
  label?: unknown;
  description?: unknown;
  language?: unknown;
  tags?: unknown[];
  preview?: unknown;
}

/** One voice from a provider's answer, or undefined when its id is not one a request can carry. */
export function voiceFrom(raw: RawVoice): TtsVoice | undefined {
  // The id goes into a request as it is, so it is checked as sent, never cleaned up first.
  if (typeof raw.id !== 'string' || !VOICE_ID.test(raw.id)) return undefined;
  const name = raw.id;
  const label = cap(raw.label, 80);
  const description = cap(raw.description, 300);
  const language = cap(raw.language, 40);
  const tags = (raw.tags ?? [])
    .map((t) => cap(t, 30))
    .filter((t): t is string => t !== undefined)
    .slice(0, 8);
  const preview = previewOf(raw.preview);
  return Object.freeze({
    name,
    ...(label !== undefined && label !== name ? { label } : {}),
    ...(description === undefined ? {} : { description }),
    ...(language === undefined ? {} : { language }),
    ...(tags.length === 0 ? {} : { tags: Object.freeze(tags) }),
    ...(preview === undefined ? {} : { preview }),
  });
}

/** The voices of a provider's answer, each id once, at most `ACCOUNT_VOICES_CAP`. */
export function voicesFrom(raws: readonly RawVoice[]): readonly TtsVoice[] {
  const seen = new Set<string>();
  const out: TtsVoice[] = [];
  for (const raw of raws) {
    const voice = voiceFrom(raw);
    if (voice === undefined || seen.has(voice.name)) continue;
    seen.add(voice.name);
    out.push(voice);
    if (out.length === ACCOUNT_VOICES_CAP) break;
  }
  return Object.freeze(out);
}

/** A GET of a provider's voice list as JSON; a refusal or anything but JSON throws. */
export async function getJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetchImpl(url, { headers, signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`the voice list was refused with status ${response.status}`);
  }
  return response.json();
}

/** `value[key]` when `value` is an object, else undefined. */
export const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** `value` when it is an array, else an empty one. */
export const items = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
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
