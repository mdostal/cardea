// S11.25: "How it is built" takes the recommended set when the operator presses Enter or skips it,
// and the review lists every piece of the stack.
import { expect, it } from 'vitest';
import { STACK_PIECES } from '../../src/adapters/stack.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { presetOf, reviewLines } from '../../src/wizard/steps/core.js';
import { plainAnswers, request, setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';

const REVIEW = [
  'How it is built: the recommended set',
  // Without a phone nothing listens or speaks for it: the pieces are not needed (PANT-3162, walkthrough #12).
  'Voice · Listening and speaking: Not needed (recommended)',
  'Voice · Speech to text: Not needed (recommended)',
  'Voice · Text to speech: Not needed (recommended)',
  'Thinking · Conversation model: Google Gemini (recommended)',
  'Remembering · Memory: Built-in memory (recommended)',
  'Remembering · Finding related notes: Not needed (recommended)',
  'Storing · Storage: This machine (recommended)',
];

it('S11.25 Enter at "How it is built" sets the recommended adapter of every piece and the review lists them', async () => {
  const h = setupHome();
  // The model is the one piece a person chooses in "Where it runs"; Enter takes everything else.
  // Enter skips "Phone provider" and "Where it runs" (PANT-3162), so both are set up here, without a phone.
  const prompter = scriptedPrompter({
    ...IDENTITY,
    'phone.skip': false,
    'reach.phone': false,
    'where.skip': false,
    'where.models': 'hosted',
    'adapters.llm': 'llm.google',
    'llm.google.API_KEY': 'placeholder-model-key',
  });
  const result = await h.run(['setup'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(result.err).toBe('');
  expect(result.code).toBe(0);

  // One question, after the four choices; its pieces are not asked one by one.
  const asked = prompter.asked;
  expect(asked.indexOf('stack.recommended')).toBeGreaterThan(asked.indexOf('character.skip'));
  expect(asked.indexOf('stack.recommended')).toBeLessThan(asked.indexOf('screening.fit_criteria'));
  for (const piece of ['adapters.tts', 'adapters.embeddings', 'storage.adapter']) expect(asked).not.toContain(piece);
  // The step lists each piece with the recommended adapter marked, in the four groups.
  expect(prompter.shown.some((line) => /^How it is built · step 1 of \d+$/.test(line))).toBe(true);
  expect(prompter.shown.join('\n')).toMatch(/Voice · Text to speech: Not needed \(recommended\)/);
  expect(prompter.shown.join('\n')).toMatch(/Storing · Storage: This machine \(recommended\) — Cost: none/);

  // The review lists the whole stack, one line per piece.
  for (const line of REVIEW) expect(prompter.shown).toContain(line);
  expect(STACK_PIECES).toHaveLength(REVIEW.length - 1);

  const adapters = (await h.settings('studio')).adapters as Record<string, { id: string } | null>;
  expect(adapters.voice_runtime).toBeNull();
  expect(adapters.tts).toBeNull();
  expect(adapters.embeddings).toBeNull();
  expect(adapters.memory?.id).toBe('memory.builtin');
  expect(adapters.llm?.id).toBe('llm.google');
});

it('S11.25 skipping "How it is built" in a script gives the same recommended set', async () => {
  const h = setupHome();
  const created = await h.services.initInstance(
    h.home,
    request({ ...plainAnswers('quick'), 'stack.recommended': true }),
  );
  expect(created).toMatchObject({ ok: true });
  const adapters = (await h.settings('quick')).adapters as Record<string, { id: string } | null>;
  expect(adapters).toMatchObject({ voice_runtime: null, tts: null, embeddings: null, llm: null });
  expect(adapters.memory?.id).toBe('memory.builtin');
});

it('S11.25 a receptionist that answers a phone number is recommended the carrier speech runtime', () => {
  const registry = createAdapterMechanism({ env: {} }).registry;
  const answers = { ...IDENTITY, type: 'incoming-calls', 'phone.skip': false, 'reach.phone': true };
  const plan = buildWizardPlan(registry, presetOf(answers), answers);
  const header = plan.steps.find((step) => step.id === 'choice.stack');
  expect(header?.skipField).toBe('stack.recommended');
  expect(header?.fields[0]).toMatchObject({ name: 'stack.recommended', default: true });
  expect(header?.stack?.find((row) => row.capability === 'voice_runtime')).toMatchObject({
    adapter: 'voice_runtime.carrier_speech',
    recommended: 'voice_runtime.carrier_speech',
    state: 'recommended',
    from: 'Phone provider',
  });
  expect(reviewLines(plan.steps, { ...answers, 'stack.recommended': true })).toContain(
    'Voice · Listening and speaking: The phone company does the listening and speaking (recommended)',
  );
});
