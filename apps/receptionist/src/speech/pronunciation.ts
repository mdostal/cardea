// Operator-configured pronunciation hints (s10-name-pronunciation, D38): respellings or phonetic
// hints applied strictly at the TTS input boundary so the LLM never sees them as instructions and
// stored transcripts keep the normal spelling. Callers cannot change them.
import type { SpeechAudio, SpeechRequest, TtsAdapter } from '@cardea/conversation';

export const PRONUNCIATION_TERM_MAX = 80;
export const PRONUNCIATION_SPOKEN_MAX = 120;
export const PRONUNCIATIONS_MAX = 100;

/** Maps a written name or term to the respelling/phonetic text sent to TTS. */
export type PronunciationMap = Readonly<Record<string, string>>;

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function escapeRegex(value: string): string {
  return value.replace(REGEX_SPECIAL, '\\$&');
}

function matchCase(matched: string, spoken: string): string {
  const hasCase = matched.toLowerCase() !== matched.toUpperCase();
  if (!hasCase) return spoken;
  if (matched === matched.toUpperCase()) return spoken.toUpperCase();
  if (matched === matched.toLowerCase()) return spoken.toLowerCase();
  return spoken;
}

/**
 * Applies operator pronunciation hints to text about to be sent to a TTS adapter.
 *
 * Matches on Unicode word boundaries, longest terms first, in a single pass so partial words are
 * never corrupted and a replacement's output is never re-replaced. Preserves all-caps and
 * all-lowercase casing; mixed-case / Title Case matches use the operator's spoken form as written.
 */
export function applyPronunciations(text: string, pronunciations: PronunciationMap | undefined): string {
  if (text === '' || pronunciations === undefined) return text;
  const entries = Object.entries(pronunciations).filter(([term, spoken]) => term !== '' && spoken !== '');
  if (entries.length === 0) return text;

  // Longest terms first so multi-word or longer names win over shorter prefixes.
  entries.sort(([a], [b]) => b.length - a.length);

  const lookup = new Map<string, string>();
  const patterns: string[] = [];
  for (const [term, spoken] of entries) {
    const key = term.toLowerCase();
    if (lookup.has(key)) continue;
    lookup.set(key, spoken);
    const escaped = escapeRegex(term);
    const startBound = WORD_CHAR.test(term[0] ?? '') ? '(?<![\\p{L}\\p{N}_])' : '';
    const endBound = WORD_CHAR.test(term[term.length - 1] ?? '') ? '(?![\\p{L}\\p{N}_])' : '';
    patterns.push(`${startBound}${escaped}${endBound}`);
  }

  if (patterns.length === 0) return text;
  const pattern = new RegExp(patterns.join('|'), 'giu');
  return text.replace(pattern, (matched) => {
    const spoken = lookup.get(matched.toLowerCase());
    return spoken === undefined ? matched : matchCase(matched, spoken);
  });
}

/**
 * Wraps a `TtsAdapter` so every `speak` call applies the operator's pronunciation hints to `req.text`
 * right at the TTS boundary, leaving transcripts and LLM context untouched.
 */
export function wrapTtsWithPronunciations(
  adapter: TtsAdapter,
  pronunciations: PronunciationMap | (() => PronunciationMap | undefined),
): TtsAdapter {
  const resolve = typeof pronunciations === 'function' ? pronunciations : () => pronunciations;
  return Object.freeze({
    id: adapter.id,
    formats: adapter.formats,
    maxChars: adapter.maxChars,
    speak(req: SpeechRequest): Promise<SpeechAudio> {
      const text = applyPronunciations(req.text, resolve());
      return adapter.speak(text === req.text ? req : { ...req, text });
    },
  });
}
