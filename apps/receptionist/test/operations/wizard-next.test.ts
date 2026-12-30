// UI.74, UI.75: wizard.next serves the terminal wizard's own plan to the browser, and a protected
// value sent to it is refused, naming the field, on every surface, and written nowhere.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { afterAll, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices, ReceptionistSummary } from '../../src/operations/types.js';
import type { Slug } from '../../src/store/slug.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { apiClient, mcpClient } from '../support/control-clients.js';
import {
  applySpy,
  IDENTITY,
  MODEL_DEFAULTS,
  ROLE_DEFAULTS,
  scriptedPrompter,
  testRegistry,
} from '../wizard/support.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function scratchHome(): HomePath {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-wizard-next-'));
  scratch.push(dir);
  return dir as HomePath;
}

interface Recorded {
  calls: unknown[];
}

/** Services with the test registry; every call is recorded so a test can look for a leaked value. */
function wizardServices(opts: { receptionists?: string[]; held?: string[] } = {}): OperationServices & Recorded {
  const calls: unknown[] = [];
  const rows: ReceptionistSummary[] = (opts.receptionists ?? []).map((slug) => ({
    slug: slug as Slug,
    brand: 'Example Studio',
    state: 'ready',
  }));
  const unused = async (...args: unknown[]): Promise<never> => {
    calls.push(args);
    throw new Error('not used by wizard.next');
  };
  return {
    calls,
    initInstance: unused,
    createReceptionist: unused,
    listReceptionists: async (...args) => {
      calls.push(args);
      return rows;
    },
    receptionistStatus: unused,
    callRecords: unused,
    listAdapters: unused,
    showAdapter: unused,
    checkAdapter: unused,
    rotateOperatorToken: unused,
    doctor: unused,
    showSettings: unused,
    setSetting: unused,
    setAdapter: unused,
    settingsWizard: unused,
    showInstallSettings: unused,
    setInstallSetting: unused,
    showAnswerRules: unused,
    previewAnswerRules: unused,
    setAnswerRules: unused,
    previewAccountRules: unused,
    setAccountRules: unused,
    wizard: {
      registry: testRegistry(),
      secretPresent: async (...args) => {
        calls.push(args);
        return (opts.held ?? []).includes(`${args[1].adapterId}.${args[1].name}`);
      },
    },
  };
}

const REPLIES = {
  // A person who chooses a carrier sets the phone up first; Enter would skip it (PANT-3162).
  'phone.skip': false,
  'adapters.numbers': 'numbers.alpha',
  'numbers.alpha.ACCOUNT_KEY': 'placeholder-account-key',
  'numbers.alpha.plan': 'local',
  'numbers.alpha.region': 'ny',
  'recording.audio_default': true,
  'assistant.1.name': 'Nora',
  'talk.first': false,
  ...IDENTITY,
} as const;

/** The pages before the business name, answered. */
const NAMED = { ...ROLE_DEFAULTS, 'assistant.1.name': 'Nora' };

interface NextReply {
  next: {
    id: string;
    fields: {
      name: string;
      kind: string;
      default?: string | boolean;
      suggested?: string | boolean;
      suggestedFrom?: string;
      silent?: boolean;
    }[];
  } | null;
  steps: { id: string; title: string }[];
  progress: { index: number; total: number };
  problems: { field: string | null; message: string }[];
  protected_values: { field: string; present: boolean; after_apply: boolean; command: string; at_approval?: true }[];
  unavailable: string[];
  review: string[];
}

describe('wizard.next (UI.74, UI.75)', () => {
  it('reports each section and returns the settings commands on the browser review', async () => {
    const ctx = createOperationContext({ home: scratchHome(), via: 'api', services: wizardServices() });
    const answers: Record<string, string | boolean> = { ...IDENTITY, type: 'incoming-calls' };
    // The assistants and roles steps come first, before the numbered sections (PANT-3395).
    const first = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
    expect(first.next?.id).toBe('assistant.1');
    Object.assign(answers, ROLE_DEFAULTS, { 'talk.first': false });
    for (const [choiceIndex, name] of ['model', 'phone', 'where', 'integrations', 'character'].entries()) {
      const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
      const skipField = `${name}.skip`;
      expect(reply.next).toMatchObject({ choiceIndex, skipField });
      answers[skipField] = true;
    }
    const sound = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
    expect(sound.next?.id).toBe('room_sound');
    expect(sound.next?.fields[0]).toMatchObject({ name: 'room_sound.choice', default: 'none' });
    for (const field of sound.next?.fields ?? []) {
      if (field.default !== undefined) answers[field.name] = field.default;
    }
    const review = (await operations.invoke(ctx, 'wizard.next', {
      answers: {
        ...answers,
        'stack.recommended': true,
        'storage.adapter': 'storage.local',
        'screening.fit_criteria': '',
        'screening.greeting': '',
        'sellers.handling': 'hear_out',
        'forward.number': '',
        'forward.label': 'the owner',
        'persona.sound': 'casual',
        'persona.offers': '',
        'context_asks.now': false,
        'recording.audio_default': false,
        'recording.announce': true,
        'recording.wording': 'short',
        'recording.own_sentence': '',
      },
    })) as NextReply;
    expect(review.next).toBeNull();
    expect(
      review.review.filter((line) => line.startsWith('Skipped ') && line.includes('cardea settings wizard studio')),
    ).toHaveLength(5);
    expect(review.review).toContain('How it is built: the recommended set');
    expect(review.protected_values).toEqual([]);
  });

  it('same plan as the terminal wizard', async () => {
    // The terminal wizard, answered at the prompt.
    const prompter = scriptedPrompter(REPLIES);
    const spy = applySpy();
    const terminal = await runWizard({ registry: testRegistry(), scripted: false, prompter, apply: spy.apply });
    expect(terminal.ok).toBe(true);
    const terminalAnswers = spy.calls[0]?.answers as Answers;
    const terminalPlan = buildWizardPlan(testRegistry(), presetOf(terminalAnswers), terminalAnswers);

    // The browser wizard: wizard.next, answered the way the form fills a step (Enter's value unless typed).
    const services = wizardServices();
    const ctx = createOperationContext({ home: scratchHome(), via: 'api', services });
    const answers: Record<string, string | boolean> = {};
    const asked: string[] = [];
    let reply: NextReply | undefined;
    for (let turn = 0; turn < 40; turn += 1) {
      reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
      if (reply.next === null) break;
      expect(reply.progress.index).toBe(reply.steps.findIndex((step) => step.id === reply?.next?.id));
      for (const field of reply.next.fields) {
        if (field.silent === true) {
          if (field.default !== undefined) answers[field.name] = field.default;
          continue;
        }
        asked.push(field.name);
        // The secret is typed at a terminal; the browser sends nothing for it.
        if (field.kind === 'secret') continue;
        const typed = (REPLIES as Record<string, string | boolean>)[field.name];
        answers[field.name] = typed ?? field.suggested ?? field.default ?? '';
      }
    }
    expect(reply?.next).toBeNull();
    // The metric: steps that differ between the terminal and the browser wizard. Target 0.
    const differing =
      Math.max(terminalPlan.steps.length, reply?.steps.length ?? 0) -
      terminalPlan.steps.filter((step, i) => reply?.steps[i]?.id === step.id && reply.steps[i]?.title === step.title)
        .length;
    expect(differing).toBe(0);
    expect(asked).toEqual(prompter.asked);
    expect(reply?.progress).toEqual({ index: terminalPlan.steps.length, total: terminalPlan.steps.length });
    expect(reply?.unavailable).toEqual(terminalPlan.unavailable);
    // Not set up yet: the key is typed at a terminal once the receptionist exists.
    expect(reply?.protected_values).toEqual([
      {
        field: 'numbers.alpha.ACCOUNT_KEY',
        present: false,
        after_apply: true,
        command: 'cardea settings wizard studio numbers',
      },
    ]);
    // The key not set says what it is for, that setup finishes without it, and how to give it.
    expect(reply?.review).toContain(
      'Account key (Test numbers.alpha): lets Cardea use your phone carrier account for the number. Setup finishes without it; until it is given, studio answers no phone calls. Type it in the terminal: cardea settings wizard studio numbers',
    );
    expect(reply?.review).toContain('Region: ny');

    // A check message comes back beside its field, as the prompt shows it.
    const bad = (await operations.invoke(ctx, 'wizard.next', {
      answers: { ...answers, 'numbers.alpha.region': 'new york' },
    })) as NextReply;
    expect(bad.next?.id).toBe('numbers.alpha.region');
    expect(bad.problems).toEqual([{ field: 'numbers.alpha.region', message: 'region is two letters, like "ny".' }]);
  });

  it('reconfiguring one capability walks only its steps and asks a missing key at approval (PANT-3412)', async () => {
    const services = wizardServices({ receptionists: ['studio'] });
    const ctx = createOperationContext({ home: scratchHome(), via: 'api', services });
    const input = {
      slug: 'studio',
      capability: 'numbers',
      answers: { 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.plan': 'national' },
    };
    const waiting = (await operations.invoke(ctx, 'wizard.next', input)) as NextReply;
    expect(waiting.steps.map((s) => s.id)).toEqual([
      'adapters.numbers',
      'numbers.alpha.account',
      'review',
      'apply',
      'verify',
    ]);
    // The key is not held, so the person approving the change types it in the page; the plan goes on.
    expect(waiting.next).toBeNull();
    expect(waiting.protected_values).toEqual([
      {
        field: 'numbers.alpha.ACCOUNT_KEY',
        present: false,
        after_apply: false,
        command: 'cardea settings wizard studio numbers',
        at_approval: true,
      },
    ]);
    expect(waiting.review).toContain('Account key: you type it in the page when you approve this change');
    expect(waiting.review).not.toContain('Account key: set');

    const held = wizardServices({ receptionists: ['studio'], held: ['numbers.alpha.ACCOUNT_KEY'] });
    const ready = (await operations.invoke(
      createOperationContext({ home: scratchHome(), via: 'api', services: held }),
      'wizard.next',
      input,
    )) as NextReply;
    expect(ready.next).toBeNull();
    expect(ready.protected_values[0]?.present).toBe(true);
    expect(ready.protected_values[0]?.at_approval).toBeUndefined();
    expect(ready.review).toContain('Account key: set');
  });

  it('a secret value is refused and not echoed', async () => {
    const value = 'placeholder-secret-7f3a9c';
    const home = scratchHome();
    const services = wizardServices({ receptionists: ['studio'] });
    const deps = { home, services };
    const answers = { ...IDENTITY, 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.ACCOUNT_KEY': value };
    const results = [
      await apiClient(deps, { scopes: ['read'] }).post('wizard.next', { answers }),
      await mcpClient(deps, { scopes: ['read'] }).callTool('wizard.next', { answers }),
      await apiClient(deps, { scopes: ['read'] }).post('wizard.next', {
        answers: { ...IDENTITY, 'adapters.numbers': 'numbers.alpha', 'numbers.alpha.ACCOUNT_KEY_FILE': value },
      }),
    ];
    for (const [i, result] of results.entries()) {
      expect(result.status).toBe(400);
      expect(result.data).toBeUndefined();
      expect(result.error).toMatch(/^numbers\.alpha\.ACCOUNT_KEY(_FILE)? is a protected value/);
      expect(result.error).not.toContain(value);
      // The page (the operator API) names the Approvals page; MCP keeps the terminal's command (PANT-3649).
      if (i === 1) expect(result.error).toContain('cardea settings wizard studio numbers');
      else {
        expect(result.error).toContain('Type it in the page when you approve the change, on the Approvals page.');
        expect(result.error).not.toContain('cardea ');
      }
    }
    // Nothing reached a service, and nothing was written under the home.
    expect(JSON.stringify(services.calls)).not.toContain(value);
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    for (const file of files(home)) expect(readFileSync(file, 'utf8')).not.toContain(value);
  });

  it('suggests the short name from the name callers hear, clear of the receptionists that exist (PANT-2741)', async () => {
    const slugOf = (reply: NextReply) => reply.next?.fields.find((field) => field.name === 'slug');
    const services = wizardServices({ receptionists: ['example-tax-desk', 'example-tax-desk-2'] });
    const ctx = createOperationContext({ home: scratchHome(), via: 'api', services });

    // Nothing typed yet: no suggestion, and the field says what it follows.
    const empty = (await operations.invoke(ctx, 'wizard.next', { answers: NAMED })) as NextReply;
    expect(slugOf(empty)).toMatchObject({ name: 'slug', suggestedFrom: 'brand' });
    expect(slugOf(empty)?.suggested).toBeUndefined();

    const named = (await operations.invoke(ctx, 'wizard.next', {
      answers: { ...NAMED, brand: 'Example Tax Desk' },
    })) as NextReply;
    expect(named.next?.id).toBe('identity');
    expect(slugOf(named)?.suggested).toBe('example-tax-desk-3');

    // A caller limited to some receptionists learns nothing of the others from the suggestion.
    const limited = {
      ...createOperationContext({ home: scratchHome(), via: 'api', services }),
      receptionists: ['example-tax-desk'],
    };
    const reply = (await operations.invoke(limited, 'wizard.next', {
      answers: { ...NAMED, brand: 'Example Tax Desk' },
    })) as NextReply;
    expect(slugOf(reply)?.suggested).toBe('example-tax-desk-2');
  });

  it('a refusal leads with the label and sits beside its field, without the answers key (PANT-3163)', async () => {
    const ctx = createOperationContext({ home: scratchHome(), via: 'api', services: wizardServices() });
    const reply = (await operations.invoke(ctx, 'wizard.next', {
      answers: { ...NAMED, brand: 'Example Studio', slug: '' },
    })) as NextReply;
    expect(reply.next?.id).toBe('identity');
    const slug = reply.problems.find((problem) => problem.field === 'slug');
    expect(slug?.message).toMatch(/^Short name is required/);
    expect(reply.problems.map((problem) => problem.message).join(' ')).not.toContain('(slug)');
  });
});
