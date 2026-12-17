// S11.28: the answers file sets the stack with `stack: recommended`, or piece by piece in a nested
// `stack:` block, and a scripted setup finishes without a question. Keys that contradict each other
// are refused, naming them, and nothing is created.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Answers, createRegistry } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import type { OperationServices } from '../../src/operations/types.js';
import { parseSlug } from '../../src/store/slug.js';
import { loadAnswersFile as loadStrict } from '../../src/wizard/answers.js';
import { loadAnswersFile as loadFlat } from '../../src/wizard/answers-file.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';

/** The full setup's answers without the phone and without the OpenAI model. */
const NO_OPENAI = {
  ...NO_PHONE,
  'adapters.llm': undefined,
  'llm.openai.model': undefined,
  'llm.openai.API_KEY_FILE': undefined,
};

/** The pieces chosen by hand: a model server on this machine, and no text-to-speech. */
const STACK_BLOCK = ['stack:', '  llm: llm.openai-compatible', '  tts: none', ''].join('\n');

const IDENTITY = {
  slug: 'studio',
  brand: 'Example Studio',
  blurb: 'Design consulting.',
  'recording.audio_default': true,
};
const IDENTITY_LINES =
  'slug: studio\nbrand: Example Studio\nblurb: Design consulting.\nrecording.audio_default: true\n';

/** The adapter of each capability as `settings show` lists it. */
async function shownAdapters(h: FakeInstall): Promise<Record<string, string | null>> {
  const slug = parseSlug(SLUG);
  if (!slug.ok) throw new Error(slug.reason);
  const shown = await (h.services as OperationServices).showSettings(h.home, slug.slug);
  if (!shown.ok) throw new Error(shown.reason);
  return Object.fromEntries(shown.adapters.map(({ capability, adapter }) => [capability, adapter]));
}

it('S11.28 stack: recommended sets up the recommended set with no question', async () => {
  const h = fakeInstall();
  try {
    // No `collect` and no terminal: a question would fail the run.
    const init = await h.run(['init', '--answers', h.answersFile({ ...NO_PHONE, stack: 'recommended' })]);
    expect(init.err).toBe('');
    expect(init.exitCode).toBe(0);
    expect(await shownAdapters(h)).toMatchObject({
      llm: 'llm.openai',
      memory: 'memory.builtin',
      tts: null,
      embeddings: null,
    });
  } finally {
    await h.close();
  }
});

it('S11.28 a nested stack block chooses the pieces it names, and the others stay recommended', async () => {
  const h = fakeInstall();
  try {
    const file = h.answersFile({
      ...NO_OPENAI,
      'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
      'llm.openai-compatible.model': 'llama3.2',
    });
    appendFileSync(file, STACK_BLOCK);
    const init = await h.run(['init', '--answers', file]);
    expect(init.err).toBe('');
    expect(init.exitCode).toBe(0);
    expect(await shownAdapters(h)).toMatchObject({
      llm: 'llm.openai-compatible',
      memory: 'memory.builtin',
      tts: null,
      embeddings: null,
    });
  } finally {
    await h.close();
  }
});

it('S11.28 stack: recommended beside a piece chosen by hand is refused, naming both, and nothing is created', async () => {
  const h = fakeInstall();
  try {
    const file = h.answersFile({ ...NO_OPENAI, 'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT, stack: 'recommended' });
    appendFileSync(file, 'stack.llm: llm.openai-compatible\n');
    const init = await h.run(['init', '--answers', file]);
    expect(init.exitCode).not.toBe(0);
    expect(init.err).toContain('stack.llm choose pieces by hand');
    expect(init.err).toContain('leave out stack: recommended');
    await expect(shownAdapters(h)).rejects.toThrow();
  } finally {
    await h.close();
  }
});

it('S11.28 a piece that is not part of the stack is refused, naming it', async () => {
  const h = fakeInstall();
  try {
    const file = h.answersFile(NO_PHONE);
    appendFileSync(file, 'stack:\n  calendar: calendar.ics-feed\n');
    const init = await h.run(['init', '--answers', file]);
    expect(init.exitCode).not.toBe(0);
    expect(init.err).toContain('stack.calendar is not a piece of the stack');
  } finally {
    await h.close();
  }
});

it('S11.28 both answers-file readers turn the stack keys into the wizard answers', async () => {
  const h = fakeInstall();
  try {
    const registry = createRegistry({ capabilities: CAPABILITY_IDS, adapters: ADAPTERS });
    const recommended = join(h.scratch, 'recommended.yaml');
    writeFileSync(recommended, `${IDENTITY_LINES}stack: recommended\n`);
    const manual = join(h.scratch, 'manual.yaml');
    writeFileSync(manual, `${IDENTITY_LINES}llm.openai-compatible.baseUrl: ${LOCAL_ENDPOINT}\n${STACK_BLOCK}`);

    const readers: ((path: string) => Answers)[] = [
      (path) => {
        const loaded = loadFlat(path);
        if (!loaded.ok) throw new Error(loaded.reason);
        return loaded.answers;
      },
      (path) => loadStrict(path, registry).answers,
    ];
    for (const plain of readers) {
      expect(plain(recommended)).toEqual({ ...IDENTITY, 'stack.recommended': true });
      expect(plain(manual)).toEqual({
        ...IDENTITY,
        'llm.openai-compatible.baseUrl': LOCAL_ENDPOINT,
        'stack.recommended': false,
        'adapters.llm': 'llm.openai-compatible',
        'adapters.tts': 'none',
      });
    }
  } finally {
    await h.close();
  }
});
