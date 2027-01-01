// R0.16, R0.17: the extension proof (B6.9). Three adapters of the reserved `numbers` capability,
// defined in test support only, are registered in a registry built through createRegistry with the
// application's own capability list. With nothing else changed, the wizard asks their steps, apply
// stores their settings and their protected values (through `secrets.local`, in `secrets.env`), and
// `settings show` and the doctor report each. A value entered for one provider is out of reach of
// every other provider's adapter and never shows in anyone's settings.
//
// The claim is narrow: numbers by adapter alone. The phone channel needs engine and core work.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Answers, Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { secretsLocal } from '../../src/adapters/secrets-local.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { createProgram } from '../../src/cli/program.js';
import { inspectAdapter } from '../../src/core/doctor.js';
import { coreServices } from '../../src/core/init.js';
import { type AdapterMechanism, createAdapterMechanism } from '../../src/core/main.js';
import { receptionistStatus } from '../../src/core/status.js';
import { rotateOperatorToken } from '../../src/core/token.js';
import type { HomePath } from '../../src/home/resolve.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { checkStoredSettings, createSettingsChooser, createSettingsServices } from '../../src/settings/service.js';
import { planSetup } from '../../src/wizard/apply.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { createSetupServices } from '../../src/wizard/setup.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { envName } from '../support/adapter-home.js';
import { NUMBERS_TEST_ADAPTERS, type NumbersTestAdapter } from '../support/numbers-test-adapters.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { BY, files, OS_USER, secretsEnv } from './setup-support.js';
import { applySpy, testAdapter } from './support.js';

const SRC = join(import.meta.dirname, '..', '..', 'src');
const MEMORY_INFO = { id: 'info', title: 'Built-in memory', help: 'Nothing to set.', fields: [] };

/** The build's list as a build that adds the test adapters would have it: nothing else changes. */
const ADAPTERS = [
  secretsLocal,
  testAdapter('memory.builtin', [MEMORY_INFO]),
  ...NUMBERS_TEST_ADAPTERS.map((adapter) => adapter.descriptor),
];

/** One receptionist per test adapter, each with its own distinctive protected value. */
const CASES = NUMBERS_TEST_ADAPTERS.map((adapter, i) => ({
  adapter,
  slug: `desk-${i + 1}`,
  // Distinctive and not shaped like any provider's key, so the repository scan stays clean.
  value: `sentinel-numbers-${i + 1}-4be1a07c-never-shown`,
}));

const idOf = (adapter: NumbersTestAdapter): string => adapter.descriptor.id;
const secretField = (adapter: NumbersTestAdapter): string => `${idOf(adapter)}.${adapter.secret}`;

/** The scripted answers that choose `adapter` and give its settings; the protected value travels beside them. */
function answersFor(adapter: NumbersTestAdapter, slug: string): Answers {
  return {
    slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'recording.audio_default': false,
    'adapters.numbers': idOf(adapter),
    ...Object.fromEntries(
      Object.entries(adapter.settings).map(([field, value]) => [`${idOf(adapter)}.${field}`, value]),
    ),
  };
}

interface ExtensionHome {
  home: HomePath;
  mechanism: AdapterMechanism;
  services: OperationServices;
  run(argv: string[]): Promise<{ out: string; err: string; code: number }>;
}

/**
 * A home that does not exist yet, with the application's real services over a registry of
 * `secrets.local`, a built-in memory and the three test numbers adapters: what a build that adds
 * those adapters to its list would have.
 */
function extensionHome(): ExtensionHome {
  const home = join(testHomeRoot(), 'instance') as HomePath;
  const mechanism = createAdapterMechanism({ env: {}, adapters: ADAPTERS });
  const services: OperationServices = {
    ...coreServices,
    receptionistStatus,
    rotateOperatorToken,
    // The doctor is checked through the adapter mechanism below, not through `cardea doctor`.
    doctor: async () => [],
    ...createSetupServices({ registry: mechanism.registry, open: mechanism.open, osUser: () => OS_USER }),
    ...mechanism.services,
    ...createSettingsServices({ registry: mechanism.registry, osUser: () => OS_USER }),
  };
  return {
    home,
    mechanism,
    services,
    async run(argv) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
  };
}

/** Runs the scripted wizard once per test adapter: `init` for the first, `receptionist add` for the rest. */
async function setUpEach(h: ExtensionHome): Promise<void> {
  for (const [i, { adapter, slug, value }] of CASES.entries()) {
    const request = {
      answers: answersFor(adapter, slug),
      by: BY,
      secrets: new Map([[secretField(adapter), Secret.of(value)]]),
    };
    const result =
      i === 0 ? await h.services.initInstance(h.home, request) : await h.services.createReceptionist(h.home, request);
    expect(result, `${idOf(adapter)} for ${slug}`).toMatchObject({ ok: true, slug, problems: [] });
  }
}

/** Every file under `dir`, recursively. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

/** Every file under `home` whose bytes hold `value`. */
function holders(home: string, value: string): string[] {
  const needle = Buffer.from(value, 'utf8');
  return files(home).filter((rel) => readFileSync(join(home, rel)).includes(needle));
}

interface ShownSettings {
  adapters: { capability: string; adapter: string | null; settings: string }[];
}

// These tests build several databases each; a saturated host needs the headroom.
describe('R0.16 wizard: a capability extended by adapters alone', { timeout: 180_000 }, () => {
  it('three numbers adapters are set up by adding adapters alone', async () => {
    const h = extensionHome();
    // The registry is the application's: every capability id, built through createRegistry.
    expect(h.mechanism.registry.capabilities).toEqual([...CAPABILITY_IDS]);
    expect(h.mechanism.registry.byCapability('numbers').map((adapter) => adapter.id)).toEqual(
      NUMBERS_TEST_ADAPTERS.map(idOf),
    );
    // No production file knows these adapters: they exist in test support only.
    const named = sourceFiles(SRC).filter((path) =>
      NUMBERS_TEST_ADAPTERS.some((adapter) => readFileSync(path, 'utf8').includes(idOf(adapter))),
    );
    expect(named).toEqual([]);

    await setUpEach(h);

    const chooser = createSettingsChooser(h.home);
    // The doctor of this home, choosing each receptionist's adapters from its stored settings.
    const doctor = createAdapterMechanism({
      env: {},
      adapters: ADAPTERS,
      choose: (scopeId, capability) => chooser.choose(scopeId, capability),
    });
    try {
      for (const { adapter, slug, value } of CASES) {
        // Each choice's steps were in the plan the wizard ran.
        const answers = answersFor(adapter, slug);
        const steps = buildWizardPlan(h.mechanism.registry, presetOf(answers), answers).steps.map((step) => step.id);
        expect(steps).toEqual(
          expect.arrayContaining(['adapters.numbers', `${idOf(adapter)}.account`, adapter.conditionalStep]),
        );

        // The stored choice is this adapter with its own settings, and nothing protected.
        const { adapters } = await chooser.forReceptionist(slug);
        expect(adapters.numbers).toEqual({ id: idOf(adapter), settings: adapter.settings });

        // settings show reports it.
        const shown = await h.run(['settings', 'show', slug, '--json']);
        expect(shown.code).toBe(0);
        const view = JSON.parse(shown.out) as ShownSettings;
        const expected = Object.entries(adapter.settings)
          .map(([field, setting]) => `${field}=${setting}`)
          .join(', ');
        expect(view.adapters.find((entry) => entry.capability === 'numbers')).toEqual({
          capability: 'numbers',
          adapter: idOf(adapter),
          settings: expected,
        });

        // The protected value is in secrets.env, under this receptionist and this adapter, and nowhere else.
        expect(secretsEnv(h.home)).toContain(`${envName(`${slug}/${idOf(adapter)}/${adapter.secret}`)}=${value}\n`);
        expect(holders(h.home, value)).toEqual([SECRETS_FILE]);
      }

      // The doctor reports each adapter, for its own receptionist, and finds nothing wrong.
      const findings = await doctor.doctor(h.home);
      expect(findings.filter((finding) => finding.level === 'fail' || finding.level === 'warn')).toEqual([]);
      for (const { adapter, slug } of CASES) {
        expect(findings).toContainEqual(
          expect.objectContaining({ receptionist: slug, adapter: idOf(adapter), level: 'ok' }),
        );
      }
      expect(await checkStoredSettings(h.home, h.mechanism.registry)).toEqual({
        ready: CASES.map(({ slug }) => slug),
        blocked: [],
      });
    } finally {
      await chooser.close();
    }
  });

  it('conditional steps follow the chosen provider', async () => {
    const h = extensionHome();
    const { registry } = h.mechanism;
    const adapterSteps = (answers: Answers): string[] =>
      buildWizardPlan(registry, presetOf(answers), answers)
        .steps.map((step) => step.id)
        .filter((id) => id.startsWith('numbers.'));

    // Before a provider is chosen, the plan has one multi-choice step offering all three, and no provider's steps.
    const open = buildWizardPlan(registry, presetOf({}), {});
    const choice = open.steps.find((step) => step.id === 'adapters.numbers');
    expect(choice?.fields[0]?.choices).toEqual([...NUMBERS_TEST_ADAPTERS.map(idOf), 'none']);
    expect(adapterSteps({})).toEqual([]);

    for (const { adapter, slug } of CASES) {
      const id = idOf(adapter);
      const answers = answersFor(adapter, slug);
      // The chosen provider's steps, its conditional one included, and no other provider's.
      expect(adapterSteps(answers)).toEqual([`${id}.account`, adapter.conditionalStep]);
      // Its other mode hides the conditional step.
      const [other] =
        adapter.descriptor.wizardSteps[0]?.fields[1]?.choices?.filter((mode) => mode !== adapter.settings.mode) ?? [];
      expect(other).toBeDefined();
      expect(adapterSteps({ ...answers, [`${id}.mode`]: other })).toEqual([`${id}.account`]);

      // A scripted run that leaves the conditional field out stops at that step, naming the field.
      const spy = applySpy();
      const conditionalField = Object.keys(adapter.settings).find((field) => field !== 'mode') ?? '';
      const { [`${id}.${conditionalField}`]: _left, ...missing } = answers;
      const stopped = await runWizard({
        registry,
        scripted: true,
        answers: missing,
        secrets: new Map([[secretField(adapter), Secret.of('sentinel-conditional-0d9e')]]),
        apply: spy.apply,
      });
      expect(stopped).toMatchObject({ ok: false });
      expect(stopped.ok ? '' : stopped.reason).toContain(`Setup stopped at ${adapter.conditionalStep}`);
      expect(stopped.ok ? '' : stopped.reason).toContain(`${id}.${conditionalField}`);
      expect(spy.calls).toEqual([]);

      // With the field given, the run completes and apply gets this provider's answers only.
      const secrets = new Map([[secretField(adapter), Secret.of('sentinel-conditional-0d9e')]]);
      const completed = await runWizard({ registry, scripted: true, answers, secrets, apply: spy.apply });
      expect(completed).toMatchObject({ ok: true });
      const [applied] = spy.calls;
      expect(applied).toBeDefined();
      if (applied === undefined) return;
      const providerKeys = Object.keys(applied.answers).filter((key) => key.startsWith('numbers.'));
      expect(providerKeys.sort()).toEqual(
        [secretField(adapter), ...Object.keys(adapter.settings).map((field) => `${id}.${field}`)].sort(),
      );
      expect(planSetup(registry, applied)).toMatchObject({ ok: true });

      // Another provider's answers are not questions of this setup: apply refuses them.
      for (const stranger of NUMBERS_TEST_ADAPTERS.filter((candidate) => candidate !== adapter)) {
        const [field, setting] = Object.entries(stranger.settings)[0] ?? ['mode', ''];
        const planned = planSetup(registry, {
          answers: { ...applied.answers, [`${idOf(stranger)}.${field}`]: setting },
          secrets: applied.secrets,
        });
        expect(planned).toEqual({
          ok: false,
          reason: `${idOf(stranger)}.${field} is not a question of this setup; remove it.`,
        });
      }
    }
  });

  it('secrets do not cross between providers', async () => {
    const h = extensionHome();
    await setUpEach(h);

    const runtime = h.mechanism.open(h.home);
    try {
      for (const { adapter: owner, slug, value } of CASES) {
        const row = await runtime.access.receptionist(slug);
        expect(row?.state).toBe('ready');
        if (row === undefined) return;

        // The owner's adapter reads its own value, in its own receptionist.
        const own = await runtime.access.scopeFor(slug, owner.descriptor);
        expect((await own.secrets.get(owner.secret))?.reveal()).toBe(value);

        for (const { adapter: other, slug: otherSlug } of CASES.filter((entry) => entry.adapter !== owner)) {
          // In the same receptionist, another provider's adapter cannot name the owner's value at all,
          // and has no value of its own.
          const scope = await runtime.access.scopeFor(slug, other.descriptor);
          await expect(async () => scope.secrets.get(owner.secret)).rejects.toThrow(
            `adapter ${idOf(other)}: secret "${owner.secret}" is not declared`,
          );
          expect(await scope.secrets.get(other.secret)).toBeUndefined();
          // Its doctor sees no value set for it here.
          const inspected = await inspectAdapter(runtime.access.doctorTarget(row, other.descriptor));
          expect(inspected.findings).toContainEqual(
            expect.objectContaining({ level: 'fail', message: `${idOf(other)}: ${other.secret} is not set` }),
          );
          expect(JSON.stringify(inspected)).not.toContain(value);

          // In another receptionist, even the owner's adapter has no value: protected values are per receptionist.
          const elsewhere = await runtime.access.scopeFor(otherSlug, owner.descriptor);
          expect(await elsewhere.secrets.get(owner.secret)).toBeUndefined();
        }
      }
    } finally {
      await runtime.close();
    }

    // No provider's value shows in any receptionist's settings, as stored or as shown.
    const values = CASES.map(({ value }) => value);
    const chooser = createSettingsChooser(h.home);
    try {
      for (const { adapter, slug } of CASES) {
        const stored = JSON.stringify(await chooser.forReceptionist(slug));
        const shown = await h.run(['settings', 'show', slug]);
        const json = await h.run(['settings', 'show', slug, '--json']);
        for (const value of values) {
          expect(stored).not.toContain(value);
          expect(shown.out).not.toContain(value);
          expect(json.out).not.toContain(value);
        }
        // Nor does any other provider's name or setting: each receptionist holds its own provider only.
        for (const other of NUMBERS_TEST_ADAPTERS.filter((candidate) => candidate !== adapter)) {
          expect(stored).not.toContain(idOf(other));
          expect(json.out).not.toContain(idOf(other));
        }
      }
    } finally {
      await chooser.close();
    }
    // Each value is stored once, in secrets.env, under its own receptionist and provider.
    for (const value of values) expect(holders(h.home, value)).toEqual([SECRETS_FILE]);
  });
});
