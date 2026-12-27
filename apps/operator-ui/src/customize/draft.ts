// What the Customize page changes and how it is sent (PANT-3532). `assistants.set` replaces the whole assistant, so
// a draft holds every field it stores, and saving sends all of them in one approval. The same fields, without the
// ones nobody hears, are what a talk or a typed test tries before anything is saved.
import type { OperationInput, TriedAssistant, VoiceProvider } from '../api/operations';
import type { CustomizePart } from './paths';

export type Stored = OperationInput<'assistants.set'>;

/** The limits `assistants.set` holds each field to. */
export const CAPS = { name: 60, tone: 120, bio: 300, style: 300, line: 300 } as const;

/** Every field as text; '' is not set. */
export interface Draft {
  name: string;
  tone: string;
  bio: string;
  character: string;
  provider: string;
  model: string;
  voice: string;
  style: string;
  meetingName: string;
}

export function draftOf(stored: Stored): Draft {
  return {
    name: stored.name,
    tone: stored.tone ?? '',
    bio: stored.bio ?? '',
    character: stored.character ?? '',
    provider: stored.voice_provider ?? '',
    model: stored.voice_model ?? '',
    voice: stored.voice ?? '',
    style: stored.voice_instructions ?? '',
    meetingName: stored.meeting_name ?? '',
  };
}

/** The draft as a talk tries it: only what is filled in. */
export function triedOf(draft: Draft): TriedAssistant {
  const set = <K extends string>(key: K, value: string) => (value.trim() ? { [key]: value.trim() } : {});
  return {
    name: draft.name.trim() || 'Assistant',
    ...set('tone', draft.tone),
    ...set('bio', draft.bio),
    ...set('character', draft.character),
    ...set('voice_provider', draft.provider),
    ...set('voice_model', draft.model),
    ...set('voice', draft.voice),
    ...set('voice_instructions', draft.style),
  };
}

/** What saving sends: every field the assistant will have. */
export function storedOf(assistant: string, draft: Draft): Stored {
  return {
    assistant,
    ...triedOf(draft),
    ...(draft.meetingName.trim() ? { meeting_name: draft.meetingName.trim() } : {}),
  };
}

/** Which part of the page each field is changed in. */
const PART_OF: Record<keyof Draft, CustomizePart> = {
  name: 'persona',
  tone: 'persona',
  bio: 'persona',
  character: 'character',
  provider: 'voice',
  model: 'voice',
  voice: 'voice',
  style: 'voice',
  meetingName: 'persona',
};

/** The parts in which two drafts differ. */
export const changedParts = (a: Draft, b: Draft): Set<CustomizePart> =>
  new Set(
    (Object.keys(PART_OF) as (keyof Draft)[])
      .filter((key) => a[key].trim() !== b[key].trim())
      .map((key) => PART_OF[key]),
  );

/** A short name for a new assistant from the name callers hear, not one of `taken`. */
export function slugOf(name: string, taken: readonly string[]): string {
  const base =
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'assistant';
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

/** The provider id behind what is stored: the adapter's id, or its short name from before ids were stored. */
export function providerOf(stored: string, providers: readonly VoiceProvider[]): VoiceProvider | undefined {
  const name = stored.trim().toLowerCase();
  const alias = name === 'gemini' ? 'google' : name;
  return providers.find((one) => one.id === name || one.id === `tts.${alias}`);
}

/** The words of one voice's description, lower case. */
export const wordsOf = (note: string | null): string[] => note?.toLowerCase().match(/[\p{L}][\p{L}-]{2,}/gu) ?? [];

/** Everyday words somebody may type, and the ones providers use for the same thing. */
const ALSO: Record<string, readonly string[]> = {
  young: ['youth'],
  calm: ['soft', 'smooth', 'gentle', 'even', 'relaxed', 'sooth'],
  friendly: ['warm', 'easy-going'],
  happy: ['cheer', 'upbeat', 'bright'],
  deep: ['gravel', 'low'],
  professional: ['clear', 'informative', 'mature'],
};

/** Whether a voice answers a search: by its name, by its description, or by another word for the same. */
export function matches(voice: { name: string; label?: string; note: string | null }, wanted: string): boolean {
  if (!wanted) return true;
  const note = (voice.note ?? '').toLowerCase();
  if (`${voice.name} ${voice.label ?? ''}`.toLowerCase().includes(wanted) || note.includes(wanted)) return true;
  return (ALSO[wanted] ?? []).some((word) => wordsOf(note).some((said) => said.startsWith(word)));
}

const DULL = new Set(['and', 'the', 'with', 'for', 'voice', 'from', 'that', 'this', 'who', 'very', 'has', 'sounds']);

/** The words to filter by: the ones the provider uses most, at most `most`, only when they tell voices apart. */
export function filterWords(voices: readonly { note: string | null }[], most = 12): string[] {
  if (voices.length < 6) return [];
  const counts = new Map<string, number>();
  for (const voice of voices)
    for (const word of new Set(wordsOf(voice.note))) if (!DULL.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count < voices.length)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, most)
    .map(([word]) => word);
}

/** The voice whose description says most of what a persona asks for; the earlier word counts first. */
export function fittingVoice<V extends { note: string | null }>(voices: readonly V[], wanted: readonly string[]) {
  for (const word of wanted) {
    const found = voices.find((voice) => wordsOf(voice.note).includes(word));
    if (found) return found;
  }
  return undefined;
}

/** Characters somebody speaks in a minute, about. */
const CHARS_A_MINUTE = 900;

/** What a new sample costs, in one line; undefined when it costs nothing extra. */
export function costLine(provider: VoiceProvider, line: string): string | undefined {
  if (provider.usd_per_minute === 0) return undefined;
  if (provider.usd_per_minute === null) return `Each new sample is billed to your own ${provider.title} account.`;
  const cost = (provider.usd_per_minute * line.length) / CHARS_A_MINUTE;
  const price = cost < 0.01 ? 'less than 1 cent' : `about ${Math.ceil(cost * 100)} cents`;
  return `A new sample costs ${price} on your own ${provider.title} account. Hearing it again is free.`;
}
