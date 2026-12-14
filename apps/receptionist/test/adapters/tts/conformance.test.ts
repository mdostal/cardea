// PANT-2511, 1: one suite for every `tts` adapter. The second subject is another shape of voice (wav only,
// a short limit), so a case written for the first adapter would fail here.
import { type TtsAdapter, TtsError, type TtsErrorKind } from '@cardea/conversation';
import { ttsConformance } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { expect, it } from 'vitest';
import { AUDIO, fakeSpeech, voiceOver } from '../../support/fake-speech.js';

/** A small voice of its own making. */
function smallVoice(overrides: Partial<TtsAdapter> = {}): TtsAdapter {
  const refuse = (kind: TtsErrorKind) => new TtsError(kind, `tts.small: ${kind}`);
  return {
    id: 'tts.small',
    formats: ['wav'],
    maxChars: 80,
    async speak({ text, format, signal }) {
      if (signal.aborted) throw refuse('cancelled');
      if (text.trim() === '') throw refuse('empty_text');
      if (text.length > 80) throw refuse('too_long');
      if (format !== 'wav') throw refuse('unsupported_format');
      return { format, audio: AUDIO.wav as Uint8Array };
    },
    ...overrides,
  };
}

ttsConformance({ id: 'tts.openai', create: async () => voiceOver(fakeSpeech()) }, vitest);
ttsConformance({ id: 'tts.small', create: async () => smallVoice() }, vitest);

it('the suite catches a voice that breaks the contract', async () => {
  const failing = async (voice: TtsAdapter) => {
    const tests: { name: string; fn: () => unknown }[] = [];
    const harness = {
      describe: (_name: string, fn: () => void) => fn(),
      it: (name: string, fn: () => unknown) => void tests.push({ name, fn }),
      expect,
    };
    ttsConformance({ id: voice.id, create: async () => voice }, harness);
    const failed: string[] = [];
    for (const { name, fn } of tests) {
      await Promise.resolve()
        .then(fn)
        .catch(() => failed.push(name));
    }
    return failed;
  };
  expect(await failing(smallVoice())).toEqual([]);
  // Says wav and gives mp3.
  const mislabelled = smallVoice();
  expect(
    await failing({
      ...mislabelled,
      speak: async (req) => ({ ...(await mislabelled.speak(req)), audio: AUDIO.mp3 as Uint8Array }),
    }),
  ).toEqual(['gives whole audio in every format it names']);
  // Speaks whatever it is asked, whoever is still listening.
  expect(
    await failing(smallVoice({ speak: async ({ format }) => ({ format, audio: AUDIO.wav as Uint8Array }) })),
  ).toEqual([
    'takes a text of the longest length and refuses a longer one',
    'refuses an empty text and a format it does not give',
    'does not speak for a caller that has gone',
  ]);
});
