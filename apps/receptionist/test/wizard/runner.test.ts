import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { AnswersFileError, loadAnswersFile } from '../../src/wizard/answers.js';
import { runWizard } from '../../src/wizard/runner.js';
import {
  applySpy,
  forbiddenPrompter,
  IDENTITY,
  MODEL_DEFAULTS,
  ROLE_DEFAULTS,
  scriptedPrompter,
  testAdapter,
  testRegistry,
  WHERE_DEFAULTS,
} from './support.js';

/** A stand-in for a protected value; it is not a real key of anything. */
const FAKE_VALUE = 'placeholder-account-value-0001';

const RECORD = { 'recording.audio_default': true };

describe('R0.16 wizard runner (B6.2)', () => {
  it('scripted run asks nothing', async () => {
    const spy = applySpy();
    const prompter = forbiddenPrompter();
    const said: string[] = [];
    const result = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD },
      prompter,
      say: (line) => void said.push(line),
      apply: spy.apply,
      verify: async () => ({ ok: true, lines: ['doctor: ok'] }),
    });

    expect(prompter.calls).toBe(0);
    expect(result).toMatchObject({ ok: true, verified: true });
    // Three answers and the recording choice; every other answer is the declared default.
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]?.answers).toEqual({
      ...IDENTITY,
      type: 'full',
      'answers.enabled': false,
      // No assistant named, so the front desk answers under its own name, with public information (PANT-3395).
      ...ROLE_DEFAULTS,
      ...MODEL_DEFAULTS,
      'phone.skip': false,
      'where.skip': false,
      ...WHERE_DEFAULTS,
      'integrations.skip': false,
      'character.skip': false,
      'stack.recommended': true,
      'storage.adapter': 'storage.local',
      'adapters.memory': 'memory.builtin',
      'adapters.numbers': 'none',
      'recording.audio_default': true,
      'recording.announce': true,
      'recording.wording': 'short',
      'recording.own_sentence': '',
      // No fit criteria and no forward target: every caller leaves a message. Terminal only.
      'screening.fit_criteria': '',
      'screening.greeting': '',
      // Sellers and would-be partners are heard out (PANT-3540).
      'sellers.handling': 'hear_out',
      'forward.number': '',
      'forward.label': 'the owner',
      // How it sounds (PANT-3007): casual and human, with the offers built from what is on.
      'persona.sound': 'casual',
      'persona.offers': '',
      'context_asks.now': false,
      'reach.browser_voice': false,
      'reach.phone': false,
      'room_sound.choice': 'none',
      'room_sound.kinds': 'home,coffee_shop,traffic,music,office,call_centre',
      'room_sound.level_dbfs': '-30',
      'character.mode': 'none',
    });
    expect(spy.calls[0]?.secrets.size).toBe(0);
    // A capability with no adapter is one line; then the lines of apply and verify.
    expect(said).toContain('llm: not available in this version');
    expect(said.slice(-2)).toEqual(['created', 'doctor: ok']);
  });

  it('a scripted run without a required answer fails naming the field and applies nothing', async () => {
    const spy = applySpy();
    const result = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { slug: 'studio', ...RECORD },
      apply: spy.apply,
    });
    expect(result).toEqual({
      ok: false,
      reason: 'Setup stopped at identity: brand has no answer (Business or personal name). Nothing was created.',
    });
    expect(spy.calls).toEqual([]);

    // A type whose memory has no default cannot be entered through.
    const centre = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD, type: 'internal-call-centre' },
      apply: spy.apply,
    });
    expect(centre).toMatchObject({ ok: false });
    expect(centre.ok ? '' : centre.reason).toContain('adapters.memory has no answer');
    expect(spy.calls).toEqual([]);
  });

  it('the same validation applies to a scripted and an interactive run', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ slug: 'Not A Slug' }, 'identity: slug: '],
      [{ type: 'call-center' }, 'type must be one of: incoming-calls, full, internal-call-centre, cautious-screener.'],
      [
        { 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.plan': 'local', 'numbers.alpha.region': 'New York' },
        'numbers.alpha.region: region is two letters, like "ny".',
      ],
    ];
    for (const [bad, message] of cases) {
      const spy = applySpy();
      const secrets = new Map([['numbers.alpha.ACCOUNT_KEY', Secret.of(FAKE_VALUE)]]);
      const scripted = await runWizard({
        registry: testRegistry(),
        scripted: true,
        answers: { ...IDENTITY, ...RECORD, ...bad },
        secrets,
        apply: spy.apply,
      });
      expect(scripted.ok ? '' : scripted.reason).toContain(message);
      expect(spy.calls).toEqual([]);

      // At the prompt the same answer is refused with the same words, and the step is asked again.
      const good: Record<string, string> = { slug: 'studio', type: 'full', 'numbers.alpha.region': 'ny' };
      const replies = Object.fromEntries(
        Object.entries(bad).map(([key, value]) => [key, good[key] === undefined ? value : [value, good[key]]]),
      );
      const prompter = scriptedPrompter({
        ...IDENTITY,
        ...RECORD,
        'phone.skip': false,
        'numbers.alpha.ACCOUNT_KEY': FAKE_VALUE,
        ...replies,
      });
      const failed = await runWizard({ registry: testRegistry(), scripted: false, prompter, apply: spy.apply }).catch(
        (error: Error) => error.message,
      );
      const seen = [...prompter.problems, typeof failed === 'string' ? failed : ''].join('\n');
      expect(seen).toContain(message);
    }
  });

  it('a protected value is never an answer: inline is refused, a held one reaches apply only', async () => {
    const chosen = { ...IDENTITY, ...RECORD, 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.plan': 'national' };

    const spy = applySpy();
    const inline = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...chosen, 'numbers.alpha.ACCOUNT_KEY': FAKE_VALUE },
      apply: spy.apply,
    });
    expect(inline.ok ? '' : inline.reason).toContain('numbers.alpha.ACCOUNT_KEY is a protected value');
    expect(inline.ok ? '' : inline.reason).toContain('numbers.alpha.ACCOUNT_KEY_FILE');
    expect(JSON.stringify(inline)).not.toContain(FAKE_VALUE);
    expect(spy.calls).toEqual([]);

    // Missing altogether: refused naming the field.
    const missing = await runWizard({ registry: testRegistry(), scripted: true, answers: chosen, apply: spy.apply });
    expect(missing.ok ? '' : missing.reason).toContain('numbers.alpha.ACCOUNT_KEY has no answer');

    // Held beside the answers (as the answers loader hands it over): apply receives the Secret.
    const held = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: chosen,
      secrets: new Map([
        ['numbers.alpha.ACCOUNT_KEY', Secret.of(FAKE_VALUE)],
        ['memory.other.UNASKED', Secret.of('placeholder-unasked-value')],
      ]),
      apply: spy.apply,
    });
    expect(held.ok).toBe(true);
    expect(spy.calls).toHaveLength(1);
    expect([...(spy.calls[0]?.secrets.keys() ?? [])]).toEqual(['numbers.alpha.ACCOUNT_KEY']);
    expect(spy.calls[0]?.secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(FAKE_VALUE);
    expect(spy.calls[0]?.answers['numbers.alpha.ACCOUNT_KEY']).toBe('[provided]');
    expect(JSON.stringify(held)).not.toContain(FAKE_VALUE);
    expect(JSON.stringify(spy.calls[0])).not.toContain(FAKE_VALUE);
  });

  it('any key may be given later in a scripted run (PANT-2743, PANT-3163)', async () => {
    const chosen = { ...IDENTITY, ...RECORD, 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.plan': 'national' };
    const spy = applySpy();
    const later = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...chosen, 'numbers.alpha.ACCOUNT_KEY': '[later]' },
      apply: spy.apply,
    });
    expect(later.ok).toBe(true);
    expect(spy.calls[0]?.answers['numbers.alpha.ACCOUNT_KEY']).toBe('[later]');
    expect(spy.calls[0]?.secrets.size).toBe(0);

    // A memory key is not the carrier's: it waits too, and the phone is not held back for it.
    const keyed = testAdapter('memory.keyed', [
      {
        id: 'space',
        title: 'Keyed memory',
        fields: [{ name: 'SPACE_KEY', label: 'Space key', kind: 'secret', required: true }],
      },
    ]);
    const waits = await runWizard({
      registry: testRegistry([keyed]),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD, 'adapters.memory': 'memory.keyed', 'memory.keyed.SPACE_KEY': '[later]' },
      apply: spy.apply,
    });
    expect(waits.ok ? '' : waits.reason).toBe('');
    expect(spy.calls[1]?.answers['memory.keyed.SPACE_KEY']).toBe('[later]');
    expect(spy.calls[1]?.secrets.size).toBe(0);

    // Any other value that is not a key file is still refused.
    const inline = await runWizard({
      registry: testRegistry([keyed]),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD, 'adapters.memory': 'memory.keyed', 'memory.keyed.SPACE_KEY': 'inline' },
      apply: spy.apply,
    });
    expect(inline.ok ? '' : inline.reason).toContain('memory.keyed.SPACE_KEY is a protected value');
    expect(spy.calls).toHaveLength(2);
  });

  it('a carrier key left empty at the prompt is given later with the command named; the review says so (PANT-2743)', async () => {
    const spy = applySpy();
    const prompter = scriptedPrompter({
      ...IDENTITY,
      'phone.skip': false,
      'adapters.numbers': 'numbers.alpha',
      'numbers.alpha.plan': 'national',
    });
    const result = await runWizard({ registry: testRegistry(), scripted: false, prompter, apply: spy.apply });
    expect(result.ok).toBe(true);
    expect(prompter.asked).toContain('numbers.alpha.ACCOUNT_KEY.later');
    expect(prompter.shown).toContain('To give it later, run at this terminal: cardea settings wizard studio numbers');
    expect(prompter.shown).toContain(
      'Account key (Test numbers.alpha): lets Cardea use your phone carrier account for the number. Setup finishes without it; until it is given, studio answers no phone calls. Type it in the terminal: cardea settings wizard studio numbers',
    );
    expect(prompter.shown).toContain('Then finish the phone: cardea settings wizard studio phone');
    expect(spy.calls[0]?.answers['numbers.alpha.ACCOUNT_KEY']).toBe('[later]');
    expect(spy.calls[0]?.secrets.size).toBe(0);
  });

  it('any other key left empty at the prompt waits too, without holding the phone back (PANT-3163)', async () => {
    const keyed = testAdapter('memory.keyed', [
      {
        id: 'space',
        title: 'Keyed memory',
        fields: [{ name: 'SPACE_KEY', label: 'Space key', kind: 'secret', required: true }],
      },
    ]);
    const spy = applySpy();
    const prompter = scriptedPrompter({
      ...IDENTITY,
      'stack.recommended': false,
      'adapters.memory': 'memory.keyed',
    });
    const result = await runWizard({ registry: testRegistry([keyed]), scripted: false, prompter, apply: spy.apply });
    expect(result.ok ? '' : result.reason).toBe('');
    expect(prompter.asked).toContain('memory.keyed.SPACE_KEY.later');
    expect(prompter.shown).toContain('To give it later, run at this terminal: cardea settings wizard studio memory');
    expect(prompter.shown.join('\n')).not.toContain('answers no phone calls');
    expect(prompter.shown).not.toContain('Then finish the phone: cardea settings wizard studio phone');
    expect(spy.calls[0]?.answers['memory.keyed.SPACE_KEY']).toBe('[later]');
    expect(spy.calls[0]?.secrets.size).toBe(0);
  });

  it('an interactive run: three answers, Enter through the rest, a protected value typed unseen', async () => {
    const spy = applySpy();
    const prompter = scriptedPrompter({
      ...IDENTITY,
      // Both sections are set up; Enter would skip them (PANT-3162).
      'phone.skip': false,
      'where.skip': false,
      'adapters.numbers': 'numbers.alpha',
      'numbers.alpha.ACCOUNT_KEY': FAKE_VALUE,
      'numbers.alpha.plan': 'national',
    });
    const result = await runWizard({
      registry: testRegistry(),
      scripted: false,
      // Handed in beforehand: the brand stands and is not asked again; a protected value does not stand.
      answers: { brand: 'Example Studio', 'numbers.alpha.ACCOUNT_KEY': 'handed-in-beforehand' },
      prompter,
      apply: spy.apply,
    });
    expect(result.ok).toBe(true);
    expect(prompter.asked).toEqual([
      // Who answers and for what comes first; with one assistant there is no grid to fill in (PANT-3395).
      'assistant.1.name',
      'assistant.1.manner',
      'assistant.1.more',
      'roles',
      'slug',
      'role.external-receptionist.knowledge',
      'model.skip',
      'talk.first',
      'phone.skip',
      'reach.phone',
      'reach.browser_voice',
      'adapters.numbers',
      'numbers.alpha.ACCOUNT_KEY',
      'numbers.alpha.plan',
      'where.skip',
      'where.place',
      'where.start_at_boot',
      // With a phone, Enter takes "start at boot", so how it starts is asked (PANT-3162, walkthrough #19).
      'where.service',
      'operator_address.provider',
      'adapters.memory',
      'integrations.skip',
      'character.skip',
      'character.mode',
      'type',
      'room_sound.choice',
      'stack.recommended',
      'screening.fit_criteria',
      'screening.greeting',
      'sellers.handling',
      'forward.number',
      'forward.label',
      'persona.sound',
      'persona.offers',
      'context_asks.now',
      'answers.enabled',
      'recording.audio_default',
      'recording.wording',
    ]);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]?.answers).toMatchObject({
      type: 'full',
      'adapters.memory': 'memory.builtin',
      'reach.phone': true,
      'where.start_at_boot': true,
      'numbers.alpha.ACCOUNT_KEY': '[provided]',
      'recording.audio_default': true,
      'recording.announce': true,
      'recording.wording': 'short',
      'recording.own_sentence': '',
    });
    expect(spy.calls[0]?.secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(FAKE_VALUE);
    // The review page lists what was answered and says only that the protected value is set.
    expect(prompter.shown).toContain('Business or personal name: Example Studio');
    expect(prompter.shown).toContain('Account key: set');
    // A capability no adapter serves is no decision: the review leaves it out (PANT-3165).
    expect(prompter.shown.join('\n')).not.toContain('not available in this version');
    expect(prompter.shown.join('\n')).not.toContain(FAKE_VALUE);
    expect(prompter.shown.join('\n')).not.toContain('handed-in-beforehand');
    // An adapter step with nothing to ask is still shown, with where it sits in its section.
    expect(prompter.shown.some((line) => /· step \d+ of \d+ · Built-in memory$/.test(line))).toBe(true);
  });

  it('apply runs once after the review is confirmed; declining or a failing apply is reported', async () => {
    const declined = applySpy();
    const no = await runWizard({
      registry: testRegistry(),
      scripted: false,
      prompter: scriptedPrompter(IDENTITY, { confirm: false }),
      apply: declined.apply,
    });
    expect(no).toEqual({ ok: false, cancelled: true, reason: 'Setup was cancelled. Nothing was created.' });
    expect(declined.calls).toEqual([]);

    const failing = applySpy({ ok: false, reason: 'the registry row could not be written; nothing remains.' });
    let verified = 0;
    const failed = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD },
      apply: failing.apply,
      verify: async () => {
        verified += 1;
        return { ok: true, lines: [] };
      },
    });
    expect(failed).toEqual({
      ok: false,
      reason: 'Setup failed at apply: the registry row could not be written; nothing remains.',
    });
    expect(failing.calls).toHaveLength(1);
    expect(verified).toBe(0);
  });

  it('setup never sets may_respond', async () => {
    for (const key of ['may_respond', 'response_rules.may_respond']) {
      for (const scripted of [true, false]) {
        const spy = applySpy();
        const result = await runWizard({
          registry: testRegistry(),
          scripted,
          answers: { ...IDENTITY, ...RECORD, [key]: true },
          prompter: forbiddenPrompter(),
          apply: spy.apply,
        });
        expect(result.ok ? '' : result.reason).toContain(`${key} cannot be set during setup`);
        expect(spy.calls).toEqual([]);
      }
    }
  });

  it('scripted runs can never set may_respond true', async () => {
    // Given an answers file that sets it, flat or nested, when loaded, then it is refused naming the field.
    const dir = mkdtempSync(join(tmpdir(), 'answers-'));
    const recording = ['recording:', '  audio_default: true'];
    for (const [key, lines] of [
      ['may_respond', ['may_respond: true']],
      ['response_rules.may_respond', ['response_rules:', '  may_respond: true']],
    ] as const) {
      const path = join(dir, 'answers.yaml');
      writeFileSync(path, `${['slug: studio', 'brand: Example Studio', ...recording, ...lines].join('\n')}\n`);
      let refused: unknown;
      try {
        loadAnswersFile(path, testRegistry());
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(AnswersFileError);
      expect((refused as AnswersFileError).field).toBe(key);
      expect((refused as AnswersFileError).message).toContain(`${key} cannot be set by an answers file or --yes`);
    }

    // Given --yes with it among the answers, when run, then the wizard refuses and applies nothing.
    const spy = applySpy();
    const refused = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: { ...IDENTITY, ...RECORD, may_respond: true },
      apply: spy.apply,
    });
    expect(refused.ok).toBe(false);
    expect(spy.calls).toEqual([]);

    // A scripted run from a file without it creates a receptionist that keeps may_respond false.
    const path = join(dir, 'answers.yaml');
    writeFileSync(
      path,
      `${['slug: studio', 'brand: Example Studio', ...recording, 'may_respond: false'].join('\n')}\n`,
    );
    const loaded = loadAnswersFile(path, testRegistry());
    const created = await runWizard({ registry: testRegistry(), scripted: true, ...loaded, apply: spy.apply });
    expect(created.ok).toBe(true);
    expect(spy.calls).toHaveLength(1);
    expect(Object.entries(spy.calls[0]?.answers ?? {}).filter(([key]) => key.endsWith('may_respond'))).toEqual([]);
  });
});
