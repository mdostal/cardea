// R0.16, R0.5: applying the wizard. A protected value typed at the prompt, or handed over beside the
// answers, ends in `secrets.env` and nowhere else (B6.3); the prompt never writes it (B6.18); and
// `init`, `receptionist add` and the operation behind them run one plan and one apply.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPrompter } from '../../src/cli/prompt.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { planSetup } from '../../src/wizard/apply.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { envName } from '../support/adapter-home.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import {
  ACCOUNT_KEY,
  alphaAnswers,
  BY,
  files,
  MEMORY_KEY,
  MEMORY_OTHER,
  NUMBERS_ALPHA,
  OS_USER,
  plainAnswers,
  request,
  SIGNING_KEY,
  secretsEnv,
  setupHome,
  snapshot,
} from './setup-support.js';
import { MODEL_DEFAULTS, ROLE_DEFAULTS, scriptedPrompter, testRegistry, WHERE_DEFAULTS } from './support.js';

// Distinctive and not shaped like any provider's key, so the repository scan stays clean.
const TYPED = 'sentinel-typed-7f3a9c2e-never-shown';
const TYPED_OPTIONAL = 'sentinel-optional-51b0d4aa-never-shown';
const HANDED = 'sentinel-handed-c09e66d1-never-shown';
const SENTINELS = [TYPED, TYPED_OPTIONAL, HANDED];

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every file under `home` whose bytes hold `value`. */
function holders(home: string, value: string): string[] {
  const needle = Buffer.from(value, 'utf8');
  return files(home).filter((rel) => readFileSync(join(home, rel)).includes(needle));
}

// These tests build several databases each; a saturated host needs the headroom.
describe('R0.16 wizard: apply', { timeout: 120_000 }, () => {
  it('sentinel secret appears only in the secrets file', async () => {
    const h = setupHome();
    // Anything written past the runtime (a logger, a stray console call) is part of the scan.
    const stray: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        stray.push(String(chunk));
        return true;
      });
    }

    // A person at the terminal: `init` with no flags, the protected values typed at the masked prompt.
    const prompter = scriptedPrompter({
      slug: 'studio',
      brand: 'Example Studio',
      blurb: 'Design consulting.',
      'model.skip': true,
      'phone.skip': false,
      'reach.phone': false,
      'adapters.numbers': 'numbers.alpha',
      [ACCOUNT_KEY]: TYPED,
      [SIGNING_KEY]: TYPED_OPTIONAL,
      'numbers.alpha.plan': 'national',
    });
    const init = await h.run(['init'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(init.err).toBe('');
    expect(init.code).toBe(0);
    expect(init.out).toContain('created: home, registry, operator token, receptionist');
    expect(init.out).toContain('problems: none');
    // The review page says only that the values are set.
    expect(prompter.shown).toEqual(expect.arrayContaining(['Account key: set', 'Signing key: set']));

    // A caller with no terminal: the operation's service, the value handed over beside the answers.
    const add = await h.services.createReceptionist(
      h.home,
      request(alphaAnswers('personal'), { [ACCOUNT_KEY]: Secret.of(HANDED) }),
    );
    expect(add).toMatchObject({ ok: true, slug: 'personal', problems: [] });

    // What was stored: the settings name the adapter and its own setting, never a protected value.
    for (const slug of ['studio', 'personal']) {
      const settings = await h.settings(slug);
      expect(settings.adapters).toMatchObject({
        numbers: { id: 'numbers.alpha', settings: { plan: 'national' } },
        memory: { id: 'memory.builtin', settings: {} },
        llm: null,
      });
      expect(settings.recording).toEqual({
        audio_default: true,
        per_call_override: true,
        announce: true,
        wording: 'short',
      });
      expect(settings.response_rules).toMatchObject({ may_respond: false });
    }
    // The choices are audited with who made them and through which surface.
    const chosen = (await h.audit('studio')).filter(
      (row) => row.actor === 'operator' && row.kind !== 'receptionist_created',
    );
    expect(
      chosen.map((row) => [row.kind, row.setting_key, row.from_value, row.to_value, row.surface, row.os_user]),
    ).toEqual([
      ['settings_changed', 'recording.wording', null, 'short', 'cli', OS_USER],
      ['settings_changed', 'recording.audio_default', 'not_chosen', 'true', 'cli', OS_USER],
      // Asked about sound, a new receptionist keeps it for a month (PANT-3736).
      ['settings_changed', 'retention.recordings_days', null, '30', 'cli', OS_USER],
      ['adapter_changed', 'adapters.numbers', 'none', 'numbers.alpha', 'cli', OS_USER],
      // The role's knowledge levels, by their key alone (PANT-3336); an outside role stores no audience.
      ['settings_changed', 'knowledge.levels', null, null, 'cli', OS_USER],
      // The screening rules are audited by their key alone.
      ['settings_changed', 'response_rules.screening', null, null, 'cli', OS_USER],
    ]);

    // The values are where the adapter reads them: its own names in the home's secrets.env, mode 0600.
    const env = secretsEnv(h.home).split('\n');
    expect(env).toContain(`${envName('studio/numbers.alpha/ACCOUNT_KEY')}=${TYPED}`);
    expect(env).toContain(`${envName('studio/numbers.alpha/SIGNING_KEY')}=${TYPED_OPTIONAL}`);
    expect(env).toContain(`${envName('personal/numbers.alpha/ACCOUNT_KEY')}=${HANDED}`);
    expect(env.filter((line) => line.startsWith('CARDEA_SECRET__'))).toHaveLength(3);
    expect(lstatSync(join(h.home, SECRETS_FILE)).mode & 0o777).toBe(0o600);
    const runtime = h.mechanism.open(h.home);
    try {
      const secrets = runtime.access.secretsFor('studio', NUMBERS_ALPHA);
      expect((await secrets.get('ACCOUNT_KEY'))?.reveal()).toBe(TYPED);
    } finally {
      await runtime.close();
    }

    // More output to scan: what the commands that describe a receptionist print.
    const shown = await h.run(['settings', 'show', 'studio']);
    const listed = await h.run(['receptionist', 'list', '--json']);
    const checked = await h.run(['adapters', 'show', 'numbers.alpha']);
    expect(shown.out).toMatch(/numbers\s+numbers\.alpha\s+plan=national/);

    // The whole-home scan, with both databases open and written so their -wal and -shm files exist.
    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    try {
      for (const row of await registry.listReceptionists()) {
        const store = await stores.get(row.slug);
        await store.run("update profile set blurb = blurb || '' where singleton = 1");
        await registry.setReceptionistState(row.id, 'blocked', 'migration_failed');
        await registry.setReceptionistState(row.id, 'ready', null);
      }
      const all = files(h.home);
      expect(all).toEqual(
        expect.arrayContaining([
          'instance.db-wal',
          'instance.db-shm',
          join('receptionists', 'studio', 'cardea.db-wal'),
          join('receptionists', 'studio', 'cardea.db-shm'),
        ]),
      );
      for (const sentinel of SENTINELS) expect(holders(h.home, sentinel), sentinel).toEqual([SECRETS_FILE]);
    } finally {
      await stores.closeAll();
      await registry.close();
    }
    // And again with the journals folded back into the databases.
    for (const sentinel of SENTINELS) expect(holders(h.home, sentinel), sentinel).toEqual([SECRETS_FILE]);

    // stdout, stderr, the logs, what the prompt showed, the audit rows and the results.
    const audits = JSON.stringify([await h.audit('studio'), await h.audit('personal'), await h.systemAudit()]);
    const texts = [
      init.out,
      init.err,
      shown.out,
      shown.err,
      listed.out,
      checked.out,
      stray.join(''),
      prompter.shown.join('\n'),
      prompter.problems.join('\n'),
      audits,
      JSON.stringify(add),
      JSON.stringify(await h.rows()),
    ];
    for (const sentinel of SENTINELS) {
      for (const text of texts) expect(text).not.toContain(sentinel);
    }
  });

  it('secret prompt does not echo', async () => {
    const h = setupHome();
    const input = new PassThrough();
    const output = new PassThrough();
    let screen = '';
    output.on('data', (chunk: Buffer) => {
      screen += chunk.toString('utf8');
    });
    // The real prompt reader on injected streams: the output stream is the only place it can write.
    const prompter = createPrompter({ input, output });
    const pending = prompter.askSecret({ name: ACCOUNT_KEY, label: 'Account key', kind: 'secret', required: true });
    for (const key of [...TYPED, '\r']) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      input.write(key);
    }
    const typed = await pending;
    expect(typed?.reveal()).toBe(TYPED);

    // Nothing of the value reached the stream: not whole, and no run of four characters of it.
    expect(screen).toContain('Account key');
    for (let i = 0; i + 4 <= TYPED.length; i += 1) expect(screen).not.toContain(TYPED.slice(i, i + 4));

    // The value read this way is applied like any other and ends in the secrets file only.
    expect((await h.services.initInstance(h.home, request(plainAnswers('studio')))).ok).toBe(true);
    const add = await h.services.createReceptionist(
      h.home,
      request(alphaAnswers('personal'), typed ? { [ACCOUNT_KEY]: typed } : {}),
    );
    expect(add.ok).toBe(true);
    expect(holders(h.home, TYPED)).toEqual([SECRETS_FILE]);
    expect(JSON.stringify(add)).not.toContain(TYPED);
  });

  it('init, receptionist add and the operation receptionist.add run the same plan and apply', async () => {
    const h = setupHome();
    const init = await h.run([
      'init',
      '--yes',
      '--receptionist',
      'studio',
      '--brand',
      'Example Studio',
      '--blurb',
      'Design consulting.',
      '--type',
      'full',
      '--no-record-audio',
    ]);
    expect(init.err).toBe('');
    const add = await h.run([
      'receptionist',
      'add',
      'personal',
      '--yes',
      '--brand',
      'Example Studio',
      '--blurb',
      'Design consulting.',
      '--type',
      'full',
      '--no-record-audio',
    ]);
    expect(add.err).toBe('');
    const answers = { ...plainAnswers('team'), type: 'full' };
    const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services });
    expect(await operations.invoke(ctx, 'receptionist.add', answers)).toMatchObject({ slug: 'team', problems: [] });

    // Three surfaces, one result: the same settings, and the audit names the surface each came through.
    const documents = [await h.settings('studio'), await h.settings('personal'), await h.settings('team')];
    expect(documents[0]).toMatchObject({ type: 'full', level: 'responding', response_rules: { may_respond: false } });
    expect(documents[1]).toEqual(documents[0]);
    expect(documents[2]).toEqual(documents[0]);
    const surface = async (slug: string) =>
      (await h.audit(slug)).filter((row) => row.setting_key === 'recording.audio_default').map((row) => row.surface);
    expect(await surface('personal')).toEqual(['cli']);
    expect(await surface('team')).toEqual(['api']);
    expect((await h.rows()).map((row) => [row.slug, row.state])).toEqual([
      ['studio', 'ready'],
      ['personal', 'ready'],
      ['team', 'ready'],
    ]);
  });

  it('an answers document cannot carry a protected value, set may_respond or name an unknown key', async () => {
    const h = setupHome();
    expect((await h.services.initInstance(h.home, request(plainAnswers('studio')))).ok).toBe(true);
    const before = snapshot(h.home);
    const rows = await h.rows();
    const ctx = createOperationContext({ home: h.home, via: 'mcp', services: h.services });
    const add = (answers: Record<string, unknown>) =>
      operations.invoke(ctx, 'receptionist.add', answers).then(
        () => 'created',
        (error: unknown) => (error as Error).message,
      );

    // Inline: refused naming the field, and the value is in no message.
    const inline = await add({ ...alphaAnswers('personal'), [ACCOUNT_KEY]: HANDED });
    expect(inline).toContain(`${ACCOUNT_KEY} is a protected value`);
    expect(inline).toContain('It is never given inline.');
    expect(inline).not.toContain(HANDED);
    // Setup never turns responding on, and takes no answer that is not one of its questions.
    expect(await add({ ...plainAnswers('personal'), 'response_rules.may_respond': true })).toContain(
      'response_rules.may_respond cannot be set during setup',
    );
    expect(await add({ ...plainAnswers('personal'), level: 'responding' })).toContain(
      'level is not a question of this setup',
    );
    // The recording question has no silent default: a script that leaves it out is refused.
    expect(await add({ slug: 'personal', brand: 'Example Studio', blurb: '' })).toContain(
      'recording.audio_default has no answer',
    );

    expect(snapshot(h.home)).toEqual(before);
    expect(await h.rows()).toEqual(rows);

    // A call with no terminal hands no key over: a required one is left for later, as a scripted run may
    // (PANT-2743, PANT-3163), and given by a person at the terminal (PANT-3396). No value comes with it.
    const later = await operations.invoke(ctx, 'receptionist.add', alphaAnswers('personal'));
    expect(later).toMatchObject({ slug: 'personal', recovered: false });
    const problems = (later as { problems?: string[] }).problems?.join('\n') ?? '';
    expect(problems).toContain('Give ACCOUNT_KEY at a terminal: cardea settings wizard personal numbers');
    expect(problems).toContain('personal answers no phone calls');
    expect(JSON.stringify(later)).not.toContain(HANDED);
  });

  it('an answer the chosen adapter has no setting for is refused, never dropped', () => {
    // The plan's test adapter asks for a plan and a region but declares neither as a setting.
    const refused = planSetup(testRegistry(), {
      answers: {
        ...plainAnswers('studio'),
        type: 'incoming-calls',
        ...ROLE_DEFAULTS,
        ...MODEL_DEFAULTS,
        'phone.skip': false,
        'where.skip': false,
        ...WHERE_DEFAULTS,
        'integrations.skip': false,
        'character.skip': false,
        'stack.recommended': true,
        'storage.adapter': 'storage.local',
        'recording.announce': true,
        'recording.wording': 'short',
        'recording.own_sentence': '',
        'adapters.memory': 'memory.builtin',
        'adapters.numbers': 'numbers.alpha',
        'numbers.alpha.ACCOUNT_KEY': '[provided]',
        'numbers.alpha.plan': 'national',
        'screening.fit_criteria': '',
        'screening.greeting': '',
        'sellers.handling': 'hear_out',
        'forward.number': '',
        'forward.label': 'the owner',
        'persona.sound': 'casual',
        'persona.offers': '',
        'context_asks.now': false,
        'reach.browser_voice': false,
        'reach.phone': false,
        'room_sound.choice': 'none',
        'room_sound.kinds': 'home',
        'room_sound.level_dbfs': '-30',
        'character.mode': 'none',
      },
      secrets: new Map([['numbers.alpha.ACCOUNT_KEY', Secret.of(HANDED)]]),
    });
    expect(refused.ok).toBe(false);
    const reason = refused.ok ? '' : refused.reason;
    expect(reason).toMatch(/numbers\.alpha\.(ACCOUNT_KEY|plan) is /);
    expect(reason).not.toContain(HANDED);
  });

  it('single-capability wizard touches only that capability', async () => {
    // B6.8, R0.15: `settings wizard studio memory` on a receptionist that uses the test numbers adapter.
    const h = setupHome([MEMORY_OTHER]);
    const init = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(HANDED) }),
    );
    expect(init.ok).toBe(true);
    const before = await h.settings('studio');
    const envBefore = secretsEnv(h.home)
      .split('\n')
      .filter((line) => line !== '');
    const audited = (await h.audit('studio')).length;
    const memoryOf = (settings: Record<string, unknown>) => (settings.adapters as Record<string, unknown>).memory;
    /** The document with the memory choice put back as it was: what must be unchanged. */
    const restMatches = (settings: Record<string, unknown>) =>
      expect({
        ...settings,
        adapters: { ...(settings.adapters as Record<string, unknown>), memory: memoryOf(before) },
      }).toEqual(before);

    // A person at the terminal: only the memory steps are asked, and the review is the confirmation.
    const prompter = scriptedPrompter({
      'adapters.memory': 'memory.other',
      [MEMORY_KEY]: TYPED,
      'memory.other.collection': 'notes',
    });
    const run = await h.run(['settings', 'wizard', 'studio', 'memory'], (answers, scope) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers, ...(scope ? { scope } : {}) }),
    );
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(prompter.asked).toEqual(['adapters.memory', MEMORY_KEY, 'memory.other.collection']);
    expect(prompter.shown).toContain('Access key: set');
    expect(prompter.shown.join('\n')).not.toMatch(/numbers|recording|brand/);

    // Only the memory choice changed; the numbers adapter, its settings and the rest stand.
    const after = await h.settings('studio');
    expect(memoryOf(after)).toEqual({ id: 'memory.other', settings: { collection: 'notes' } });
    restMatches(after);
    // The typed value went to secrets.env under the memory adapter's name; every value there before is as it was.
    const envAfter = secretsEnv(h.home).split('\n');
    expect(envAfter).toEqual(expect.arrayContaining(envBefore));
    expect(envAfter).toContain(`${envName('studio/memory.other/ACCESS_KEY')}=${TYPED}`);
    expect(holders(h.home, TYPED)).toEqual([SECRETS_FILE]);
    expect(run.out).not.toContain(TYPED);

    // Audited: one adapter change, who made it, through which surface and how it was confirmed.
    const rows = async () =>
      (await h.audit('studio'))
        .slice(audited)
        .map((row) => [row.kind, row.setting_key, row.from_value, row.to_value, row.surface, row.confirmed_via]);
    expect(await rows()).toEqual([
      ['adapter_changed', 'adapters.memory', 'memory.builtin', 'memory.other', 'cli', 'prompt'],
    ]);

    // A script: the adapter changes back only with --yes (B5.15), and the change is audited as such.
    const unconfirmed = await h.run(['settings', 'wizard', 'studio', 'memory', '--adapter', 'memory.builtin']);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.err).toContain('--yes');
    expect(memoryOf(await h.settings('studio'))).toEqual({ id: 'memory.other', settings: { collection: 'notes' } });
    const scripted = await h.run(['settings', 'wizard', 'studio', 'memory', '--adapter', 'memory.builtin', '--yes']);
    expect(scripted.err).toBe('');
    restMatches(await h.settings('studio'));
    expect((await rows()).at(-1)).toEqual([
      'adapter_changed',
      'adapters.memory',
      'memory.other',
      'memory.builtin',
      'cli',
      'yes-flag',
    ]);

    // A single-capability run cannot reach another capability's settings or protected values.
    const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services, confirmedVia: 'yes-flag' });
    const wizard = (input: Record<string, unknown>) =>
      operations.invoke(ctx, 'settings.wizard', { slug: 'studio', ...input }, { confirmed: true }).then(
        () => 'changed',
        (error: unknown) => (error as Error).message,
      );
    const settled = await h.settings('studio');
    const envSettled = secretsEnv(h.home);
    const rowsSettled = (await h.audit('studio')).length;
    expect(await wizard({ capability: 'memory', 'numbers.alpha.plan': 'local' })).toContain(
      'numbers.alpha.plan is not a question of this wizard',
    );
    expect(await wizard({ capability: 'memory', 'adapters.numbers': 'none' })).toContain(
      'adapters.numbers is not a question of this wizard',
    );
    expect(await wizard({ capability: 'memory', [ACCOUNT_KEY]: HANDED })).not.toContain(HANDED);
    expect(await wizard({ capability: 'secrets' })).toContain('secrets cannot be reconfigured');
    expect(await wizard({ 'adapters.memory': 'memory.other' })).toContain('Name the capability');

    // A change of an existing adapter without a confirmation is refused, and its protected value is rolled back.
    const refused = await h.services.settingsWizard(h.home, {
      slug: 'studio' as Slug,
      capability: 'memory',
      answers: { 'adapters.memory': 'memory.other' },
      secrets: new Map([[MEMORY_KEY, Secret.of(HANDED)]]),
      by: BY,
    });
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.reason).toContain('needs a confirmation');
    expect(JSON.stringify(refused)).not.toContain(HANDED);

    expect(await h.settings('studio')).toEqual(settled);
    expect(secretsEnv(h.home)).toBe(envSettled);
    expect(await h.audit('studio')).toHaveLength(rowsSettled);
  });
});
