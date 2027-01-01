import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createPrompter } from '../../src/cli/prompt.js';
import { operations } from '../../src/operations/index.js';
import { buildWizardPlan, type PlanField, type PlanStep } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { TYPE_PRESETS } from '../../src/wizard/steps/core.js';
import {
  RECORDING_REMINDER,
  recordingFromAnswers,
  recordingStep as stepFor,
} from '../../src/wizard/steps/recording.js';
import { testHomeRoot } from '../support/test-home.js';
import { applySpy, IDENTITY, scriptedPrompter, testRegistry } from './support.js';

function recordingStep(steps: readonly PlanStep[]): PlanStep | undefined {
  return steps.find((step) => step.id === 'recording');
}

describe('R0.16 wizard recording step (B6.19)', () => {
  it('recording is asked explicitly with record preselected', async () => {
    let audio: PlanField | undefined;
    for (const type of TYPE_PRESETS) {
      expect(type.records).toBe(true);
      const plan = buildWizardPlan(testRegistry(), type, {});
      const step = recordingStep(plan.steps);
      // After the forward target and how it sounds (and answering, for a type that may respond), before review.
      const stepIds = plan.steps.map((s) => s.id);
      expect(stepIds.slice(stepIds.indexOf('forward_target'), stepIds.indexOf('review') + 1)).toEqual([
        'forward_target',
        'sound',
        'context_asks_now',
        ...(type.level === 'responding' ? ['answers'] : []),
        ...(type.id === 'internal-call-centre' ? ['accounts'] : []),
        'recording',
        'review',
      ]);
      // The consent and retention reminder is the step's help.
      expect(step?.help).toBe(RECORDING_REMINDER);
      expect(step?.help).toMatch(/Consent:/);
      expect(step?.help).toMatch(/Where it stays:/);
      audio = step?.fields.find((field) => field.name === 'recording.audio_default');
      // "record" is the suggestion, shown preselected; it is not a default a run can fall back on.
      expect(audio).toMatchObject({ kind: 'boolean', required: true, suggested: true });
      expect(audio?.labels).toEqual({ yes: 'record', no: 'do not record' });
      expect(audio).not.toHaveProperty('default');
      expect(audio?.silent).toBeUndefined();
    }
    // A type that does not record has no such step.
    const silentType = { ...TYPE_PRESETS[0], id: 'no-recording', records: false } as (typeof TYPE_PRESETS)[number];
    expect(recordingStep(buildWizardPlan(testRegistry(), silentType, {}).steps)).toBeUndefined();

    // At the terminal: the question is put, "record" is the highlighted answer and Enter takes it.
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';
    output.on('data', (chunk: Buffer) => {
      written += chunk.toString('utf8');
    });
    if (audio === undefined) throw new Error('no recording.audio_default field');
    const pending = createPrompter({ input, output }).ask(audio, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write('\r');
    expect(await pending).toBe(true);
    expect(written).toContain('Record call audio?');
    expect(written).toContain('● record / ○ do not record');

    // In a whole interactive run the question is asked and the reminder shown.
    const prompter = scriptedPrompter({ ...IDENTITY, 'recording.audio_default': false });
    const spy = applySpy();
    await runWizard({ registry: testRegistry(), scripted: false, prompter, apply: spy.apply });
    expect(prompter.asked).toContain('recording.audio_default');
    expect(prompter.shown).toContain(RECORDING_REMINDER);
    expect(spy.calls[0]?.answers['recording.audio_default']).toBe(false);
  });

  it('no answer means no apply', async () => {
    // --yes with the three identity answers, and a fuller answers document: neither says whether to record.
    for (const answers of [
      IDENTITY,
      { ...IDENTITY, type: 'full', 'adapters.memory': 'memory.other', 'recording.announce': true },
    ]) {
      const spy = applySpy();
      const result = await runWizard({ registry: testRegistry(), scripted: true, answers, apply: spy.apply });
      expect(result).toEqual({
        ok: false,
        reason:
          'Setup stopped at recording: recording.audio_default has no answer (Record call audio?). Nothing was created.',
      });
      expect(spy.calls).toEqual([]);
      expect(recordingFromAnswers(answers)).toBeUndefined();
    }
    // Something that is not a yes or a no is not an answer either.
    const spy = applySpy();
    const vague = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, 'recording.audio_default': 'record' },
      apply: spy.apply,
    });
    expect(vague.ok ? '' : vague.reason).toContain('recording.audio_default must be true or false.');
    expect(spy.calls).toEqual([]);

    // With the answer, either way, the run applies.
    for (const audio of [true, false]) {
      const ok = applySpy();
      const result = await runWizard({
        registry: testRegistry(),
        scripted: true,
        answers: { ...IDENTITY, 'recording.audio_default': audio },
        apply: ok.apply,
      });
      expect(result.ok).toBe(true);
      expect(ok.calls[0]?.answers['recording.audio_default']).toBe(audio);
    }
  });

  it('announce is always true when audio is on', async () => {
    // Not asked: it is set true.
    const on = applySpy();
    await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, 'recording.audio_default': true },
      apply: on.apply,
    });
    expect(on.calls[0]?.answers['recording.announce']).toBe(true);
    expect(recordingFromAnswers(on.calls[0]?.answers ?? {})).toEqual({
      audio_default: true,
      announce: true,
      wording: 'short',
    });

    // Set false while audio is on: refused, naming the rule, in a scripted run.
    const refusedSpy = applySpy();
    const refused = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, 'recording.audio_default': true, 'recording.announce': false },
      apply: refusedSpy.apply,
    });
    expect(refused.ok ? '' : refused.reason).toContain(
      'recording.announce cannot be false while audio recording is on',
    );
    expect(refusedSpy.calls).toEqual([]);

    // At the prompt announce is never a question; a false handed in beforehand is refused and reset to true.
    const prompter = scriptedPrompter(IDENTITY);
    const interactive = applySpy();
    await runWizard({
      registry: testRegistry(),
      scripted: false,
      answers: { 'recording.announce': false },
      prompter,
      apply: interactive.apply,
    });
    expect(prompter.asked).not.toContain('recording.announce');
    expect(prompter.problems.join('\n')).toContain('recording.announce cannot be false while audio recording is on');
    expect(interactive.calls[0]?.answers).toMatchObject({
      'recording.audio_default': true,
      'recording.announce': true,
    });

    // Whatever an answers document says, the stored choice announces while audio is on.
    expect(recordingFromAnswers({ 'recording.audio_default': true, 'recording.announce': false })).toEqual({
      audio_default: true,
      announce: true,
    });
    // With audio off the operator may turn the announcement off.
    const off = applySpy();
    const result = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, 'recording.audio_default': false, 'recording.announce': false },
      apply: off.apply,
    });
    expect(result.ok).toBe(true);
    expect(recordingFromAnswers(off.calls[0]?.answers ?? {})).toMatchObject({
      audio_default: false,
      announce: false,
    });
  });

  it('offers three wordings with the exact words, and asks for an own sentence only when it is chosen (PANT-4294)', async () => {
    const field = (answers: Answers, name: string) => stepFor(answers).fields.find((one) => one.name === name);
    const base = { ...IDENTITY, 'recording.audio_default': true };
    const abouts = (answers: Answers) => field(answers, 'recording.wording')?.options?.map(({ about }) => about) ?? [];
    expect(field(base, 'recording.wording')).toMatchObject({ default: 'short', choices: ['short', 'long', 'own'] });
    expect(abouts(base)[0]).toMatch(/^Callers hear: “.*on a recorded line/);
    expect(abouts(base)[1]).toContain('This call is being recorded.');
    expect(field(base, 'recording.own_sentence')?.silent).toBe(true);
    const own = {
      ...base,
      'recording.wording': 'own',
      'recording.own_sentence': 'You should know this call is recorded.',
    };
    expect(field(own, 'recording.own_sentence')?.silent).toBeUndefined();
    expect(abouts(own)[2]).toContain('Callers hear: “You should know this call is recorded.');
    expect(recordingFromAnswers(own)?.wording).toBe('You should know this call is recorded.');
    // Nothing recorded, nothing asked.
    expect(field({ ...base, 'recording.audio_default': false }, 'recording.wording')?.silent).toBe(true);

    for (const sentence of ['', 'This call is not recorded.']) {
      const spy = applySpy();
      const result = await runWizard({
        registry: testRegistry(),
        scripted: true,
        answers: { ...base, 'recording.wording': 'own', 'recording.own_sentence': sentence },
        apply: spy.apply,
      });
      expect(result.ok ? '' : result.reason).toContain('recording.own_sentence');
      expect(spy.calls).toEqual([]);
    }
  });

  it('an own sentence given over the API waits for a person; the ready-made ones do not', async () => {
    const add = operations.get('receptionist.add');
    const asks = (more: object) =>
      add?.approvalRequiredWhen?.(
        { ...IDENTITY, 'recording.audio_default': true, ...more } as never,
        {
          home: join(testHomeRoot(), 'none'),
          services: {},
        } as never,
      );
    expect(await asks({ 'recording.wording': 'long' })).toBe(false);
    expect(await asks({ 'recording.wording': 'own', 'recording.own_sentence': 'Yes, this call is recorded.' })).toBe(
      true,
    );
  });
});
