// The suite every `tts` adapter passes (D24). It asks the instance what it offers and holds it to that,
// so it has no case for one adapter. Imports no test framework.
import { SPEECH_FORMATS, type SpeechRequest, speechFormatOf, type TtsAdapter, type TtsErrorKind } from '../tts.js';
import { type ConformanceRunner, defineConformance, type Harness } from './conformance.js';

/** What the suite uses of a test framework's matchers. */
interface Matchers {
  toBe(expected: unknown): unknown;
  toEqual(expected: unknown): unknown;
  toBeGreaterThan(expected: number): unknown;
}
type SpeechExpect = (value: unknown) => Matchers;

const request = (overrides: Partial<SpeechRequest>): SpeechRequest => ({
  text: 'Thanks for waiting. The meeting starts in a minute.',
  format: 'mp3',
  timeoutMs: 5_000,
  signal: new AbortController().signal,
  ...overrides,
});

/** The kind of the `TtsError` a call ended with, or what happened instead. */
async function kindOf(speaking: Promise<unknown>): Promise<TtsErrorKind | string> {
  try {
    await speaking;
    return 'it was spoken';
  } catch (error) {
    const { name, kind } = error as { name?: unknown; kind?: unknown };
    return name === 'TtsError' ? String(kind) : `not a TtsError: ${String(name)}`;
  }
}

/** Runs the suite on an adapter whose provider, faked by the caller, answers every request with audio. */
export const ttsConformance: ConformanceRunner<SpeechExpect> = defineConformance(
  'tts',
  (adapter, h: Harness<SpeechExpect>) => {
    const voice = async () => (await adapter()) as TtsAdapter;

    h.it('names itself, its formats and its limit', async () => {
      const tts = await voice();
      h.expect(/^tts\.[a-z0-9_-]+$/.test(tts.id)).toBe(true);
      h.expect(tts.formats.length).toBeGreaterThan(0);
      h.expect(tts.formats.filter((format) => !SPEECH_FORMATS.includes(format))).toEqual([]);
      h.expect(tts.maxChars).toBeGreaterThan(0);
    });

    h.it('gives whole audio in every format it names', async () => {
      const tts = await voice();
      for (const format of tts.formats) {
        const spoken = await tts.speak(request({ format }));
        h.expect(spoken.format).toBe(format);
        h.expect(speechFormatOf(spoken.audio)).toBe(format);
      }
    });

    h.it('takes a text of the longest length and refuses a longer one', async () => {
      const tts = await voice();
      const [format] = tts.formats as [SpeechRequest['format']];
      const longest = await tts.speak(request({ format, text: 'a'.repeat(tts.maxChars) }));
      h.expect(longest.audio.length).toBeGreaterThan(0);
      h.expect(await kindOf(tts.speak(request({ format, text: 'a'.repeat(tts.maxChars + 1) })))).toBe('too_long');
    });

    h.it('refuses an empty text and a format it does not give', async () => {
      const tts = await voice();
      const [format] = tts.formats as [SpeechRequest['format']];
      h.expect(await kindOf(tts.speak(request({ format, text: ' \n ' })))).toBe('empty_text');
      for (const other of SPEECH_FORMATS.filter((candidate) => !tts.formats.includes(candidate))) {
        h.expect(await kindOf(tts.speak(request({ format: other })))).toBe('unsupported_format');
      }
    });

    h.it('does not speak for a caller that has gone', async () => {
      const tts = await voice();
      const [format] = tts.formats as [SpeechRequest['format']];
      const gone = AbortSignal.abort();
      h.expect(await kindOf(tts.speak(request({ format, signal: gone })))).toBe('cancelled');
    });
  },
);
