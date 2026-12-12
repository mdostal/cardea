// R0.16, R0.5: a setup run that fails leaves nothing behind (B6.5), a rollback removes only what
// that run stored (B6.17), and a run killed between the registry row and its protected values
// leaves a receptionist that is never ready and that the next run removes (B6.16).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { inspectAdapter } from '../../src/core/doctor.js';
import { ProcessKilled } from '../../src/core/init.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { parseSlug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { envName, writeSecretsEnv } from '../support/adapter-home.js';
import {
  ACCOUNT_KEY,
  alphaAnswers,
  NUMBERS_ALPHA,
  plainAnswers,
  request,
  type SetupHome,
  SIGNING_KEY,
  secretsEnv,
  setupHome,
  snapshot,
} from './setup-support.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const ACCOUNT = 'placeholder-account-value-0011';
const SIGNING = 'placeholder-signing-value-0012';
const EARLIER = 'placeholder-earlier-value-0013';
const EARLIER_OWN = 'placeholder-earlier-own-0014';

const both = () => ({ [ACCOUNT_KEY]: Secret.of(ACCOUNT), [SIGNING_KEY]: Secret.of(SIGNING) });

const fail = (): never => {
  throw new Error('injected fault');
};
const kill = (): never => {
  throw new ProcessKilled('injected kill');
};

/** An initialised home with the receptionist `studio`, which uses no protected value. */
async function initialised(): Promise<SetupHome> {
  const h = setupHome();
  const made = await h.services.initInstance(h.home, request(plainAnswers('studio')));
  if (!made.ok) throw new Error(made.reason);
  h.faults.seen.length = 0;
  return h;
}

/** Everything a failed run must leave as it was. */
async function state(h: SetupHome) {
  return { files: snapshot(h.home), rows: await h.rows(), systemAudit: await h.systemAudit() };
}

/** The adapter check of the test numbers adapter for one receptionist, as doctor runs it. */
async function doctor(h: SetupHome, slug: string) {
  const runtime = h.mechanism.open(h.home);
  try {
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) return undefined;
    const { findings } = await inspectAdapter(runtime.access.doctorTarget(row, NUMBERS_ALPHA));
    return { state: row.state, lastError: row.lastError, levels: findings.map((finding) => finding.level), findings };
  } finally {
    await runtime.close();
  }
}

// Every test here builds and removes databases many times over; a saturated host needs the headroom.
describe('R0.16 wizard: rollback', { timeout: 120_000 }, () => {
  it('apply failure leaves nothing', async () => {
    // In `receptionist add`: a fault at each point of the create path, before the registry row.
    const h = await initialised();
    const before = await state(h);
    for (const point of ['before-rename', 'after-rename', 'at-registry-insert'] as const) {
      h.faults.arm(point, fail);
      const result = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
      expect(result.ok, point).toBe(false);
      // The message names the step, and holds no value.
      const reason = result.ok ? '' : result.reason;
      expect(reason, point).toMatch(/^Setup failed at apply: creating the receptionist failed \(injected fault\)\. /);
      expect(reason).toContain('No receptionist was created');
      expect(reason).not.toContain(ACCOUNT);
      expect(await state(h), point).toEqual(before);
      expect(readdirSync(join(h.home, 'receptionists'))).toEqual(['studio']);
    }
  });

  it('apply failure in init leaves no receptionist and no protected value', async () => {
    // On a home that does not exist yet.
    const fresh = setupHome();
    const home = `${fresh.home}-fresh` as typeof fresh.home;
    fresh.faults.arm('at-registry-insert', fail);
    const first = await fresh.services.initInstance(home, request(alphaAnswers('studio'), both()));
    expect(first.ok ? '' : first.reason).toContain('Setup failed at apply: creating the receptionist failed');
    expect(readdirSync(join(home, 'receptionists'))).toEqual([]);
    expect(secretsEnv(home)).not.toContain('CARDEA_SECRET__');
    expect(secretsEnv(home)).not.toContain(ACCOUNT);
    const registry = await openSystemStore(home);
    try {
      expect(await registry.listReceptionists()).toEqual([]);
      expect(await registry.listSystemAudit()).toEqual([]);
    } finally {
      await registry.close();
    }
    // The same command again then succeeds.
    const again = await fresh.services.initInstance(home, request(alphaAnswers('studio'), both()));
    expect(again).toMatchObject({ ok: true, slug: 'studio', created: ['receptionist'], problems: [] });
  });

  it('secret-write failure after commit leaves nothing', async () => {
    const h = await initialised();
    const before = await state(h);

    // The first value is written, then the write of the second fails.
    h.faults.arm('at-secret-write', fail, SIGNING_KEY);
    const result = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
    expect(result.ok).toBe(false);
    const reason = result.ok ? '' : result.reason;
    expect(reason).toMatch(
      /^Setup failed at apply: storing the protected value numbers\.alpha\.SIGNING_KEY failed \(injected fault\)\. /,
    );
    expect(reason).toContain('No receptionist was created');
    for (const value of [ACCOUNT, SIGNING]) expect(reason).not.toContain(value);
    // The registry row was written before the fault: the commit really happened and was taken back.
    expect(h.faults.seen).toEqual([
      'before-rename',
      'after-rename',
      'at-registry-insert',
      'after-commit',
      `at-secret-write ${ACCOUNT_KEY}`,
      `at-secret-write ${SIGNING_KEY}`,
    ]);

    // No receptionist, no directory, no audit row of it and no partial secrets.
    expect(await state(h)).toEqual(before);
    expect(existsSync(join(h.home, 'receptionists', 'personal'))).toBe(false);
    expect(readdirSync(join(h.home, 'receptionists'))).toEqual(['studio']);
    expect(secretsEnv(h.home)).not.toContain('CARDEA_SECRET__');

    // A failure after every value is written is rolled back the same way.
    h.faults.arm('after-secrets', fail);
    const late = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
    expect(late.ok ? '' : late.reason).toMatch(/^Setup failed at apply: storing the protected value .* failed/);
    expect(await state(h)).toEqual(before);

    // Nothing is in the way of the same command afterwards.
    const again = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
    expect(again).toMatchObject({ ok: true, slug: 'personal', problems: [] });
  });

  it("rollback deletes only this run's secrets", async () => {
    const h = await initialised();
    // Earlier values: another receptionist's, an install default, and one already stored under the
    // very name this run writes. The operator token line stays where init put it.
    const token = secretsEnv(h.home);
    expect(token).toMatch(/^CARDEA_OPERATOR_TOKEN=/);
    writeSecretsEnv(
      h.home,
      {
        'studio/numbers.alpha/ACCOUNT_KEY': EARLIER,
        '_install/numbers.alpha/SIGNING_KEY': EARLIER,
        'personal/numbers.alpha/ACCOUNT_KEY': EARLIER_OWN,
      },
      token,
    );
    const earlier = secretsEnv(h.home);
    const before = await state(h);

    // Both values are written (one over the earlier one), then the run fails.
    h.faults.arm('after-secrets', fail);
    const result = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('protected values that were there before were left as they were');

    // This run's new value is gone, the value it overwrote is back, and every earlier line is untouched.
    const lines = (text: string) => text.split('\n').filter(Boolean).sort();
    expect(lines(secretsEnv(h.home))).toEqual(lines(earlier));
    expect(secretsEnv(h.home)).toContain(`${envName('personal/numbers.alpha/ACCOUNT_KEY')}=${EARLIER_OWN}`);
    expect(secretsEnv(h.home)).not.toContain(envName('personal/numbers.alpha/SIGNING_KEY'));
    for (const value of [ACCOUNT, SIGNING]) expect(secretsEnv(h.home)).not.toContain(value);
    expect((await state(h)).rows).toEqual(before.rows);
    expect(existsSync(join(h.home, 'receptionists', 'personal'))).toBe(false);
  });

  it('kill between commit and secrets leaves nothing or completes', async () => {
    const h = await initialised();
    const before = await state(h);

    // The process dies right after the registry row, before any protected value is written.
    h.faults.arm('after-commit', kill);
    await expect(
      h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both())),
    ).rejects.toBeInstanceOf(ProcessKilled);

    // What is left is not a ready receptionist: it is blocked as unfinished, and doctor fails it.
    const left = await doctor(h, 'personal');
    expect(left).toMatchObject({ state: 'blocked', lastError: 'setup_incomplete' });
    expect(left?.findings).toContainEqual(
      expect.objectContaining({ level: 'fail', message: 'numbers.alpha: required secret missing: ACCOUNT_KEY' }),
    );
    const list = await h.run(['receptionist', 'list', '--json']);
    expect(JSON.parse(list.out).receptionists).toContainEqual({
      slug: 'personal',
      brand: 'Example Studio',
      state: 'blocked',
    });
    // Loading the receptionists at start does not make it ready either.
    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    try {
      expect(await stores.loadAll()).toEqual({
        ready: ['studio'],
        blocked: [{ slug: 'personal', lastError: 'setup_incomplete' }],
      });
    } finally {
      await stores.closeAll();
      await registry.close();
    }

    // Re-run with the same answers: the half-made receptionist is replaced by a complete one.
    const again = await h.services.createReceptionist(h.home, request(alphaAnswers('personal'), both()));
    expect(again).toMatchObject({ ok: true, slug: 'personal', problems: [] });
    const done = await doctor(h, 'personal');
    expect(done).toMatchObject({ state: 'ready', lastError: null, levels: ['ok'] });
    expect(secretsEnv(h.home)).toContain(`${envName('personal/numbers.alpha/ACCOUNT_KEY')}=${ACCOUNT}`);
    expect(existsSync(join(h.home, 'receptionists', 'personal', 'setup.pending'))).toBe(false);
    // One registry row and one creation in the audit for it: the killed run's are gone.
    const rows = await h.rows();
    expect(rows.map((row) => row.slug)).toEqual(['studio', 'personal']);
    const personal = rows.find((row) => row.slug === 'personal');
    expect(
      (await h.systemAudit()).filter((entry) => entry.receptionistId !== before.rows[0]?.id).map((entry) => entry.kind),
    ).toEqual(['receptionist_created', 'receptionist_ready']);
    expect((await h.systemAudit()).filter((entry) => entry.receptionistId === personal?.id)).toHaveLength(2);
  });

  it('a kill part way through the secrets is rolled back by the next run, whatever it asks for', async () => {
    const h = await initialised();
    // An earlier value under one of the names the killed run writes: it is not the killed run's to delete.
    writeSecretsEnv(h.home, { 'team/numbers.alpha/SIGNING_KEY': EARLIER_OWN }, secretsEnv(h.home));
    const before = await state(h);

    // The process dies after the first value is written.
    h.faults.arm('at-secret-write', kill, SIGNING_KEY);
    await expect(h.services.createReceptionist(h.home, request(alphaAnswers('team'), both()))).rejects.toBeInstanceOf(
      ProcessKilled,
    );
    expect(secretsEnv(h.home)).toContain(`${envName('team/numbers.alpha/ACCOUNT_KEY')}=${ACCOUNT}`);
    expect(await doctor(h, 'team')).toMatchObject({ state: 'blocked', lastError: 'setup_incomplete' });
    // Never ready in between: the registry never held it as ready.
    expect((await h.systemAudit()).map((entry) => entry.kind)).not.toContain('receptionist_ready');

    // Re-run for the same slug with other answers, which use no protected value: nothing of the
    // killed run remains, and the earlier value is still there.
    const again = await h.services.createReceptionist(h.home, request(plainAnswers('team')));
    expect(again).toMatchObject({ ok: true, slug: 'team', problems: [] });
    expect(secretsEnv(h.home)).not.toContain(ACCOUNT);
    expect(secretsEnv(h.home)).not.toContain(envName('team/numbers.alpha/ACCOUNT_KEY'));
    expect(secretsEnv(h.home)).toContain(`${envName('team/numbers.alpha/SIGNING_KEY')}=${EARLIER_OWN}`);
    expect((await h.settings('team')).adapters).toMatchObject({ numbers: null });
    expect((await h.rows()).map((row) => [row.slug, row.state])).toEqual([
      ['studio', 'ready'],
      ['team', 'ready'],
    ]);
    expect(Object.keys(snapshot(h.home)).filter((rel) => rel.includes('.tmp-'))).toEqual([]);
    expect(before.rows).toHaveLength(1);
  });

  it('a kill during init is rolled back when init is re-run', async () => {
    const h = setupHome();
    h.faults.arm('after-commit', kill);
    await expect(h.services.initInstance(h.home, request(alphaAnswers('studio'), both()))).rejects.toBeInstanceOf(
      ProcessKilled,
    );
    expect(await doctor(h, 'studio')).toMatchObject({ state: 'blocked', lastError: 'setup_incomplete' });

    // `init` again, this time for another slug: the unfinished first receptionist is not in the way.
    const slug = parseSlug('front-desk');
    const again = await h.services.initInstance(h.home, request(alphaAnswers('front-desk'), both()));
    expect(again).toMatchObject({
      ok: true,
      slug: slug.ok ? slug.slug : '',
      created: ['receptionist'],
      existed: ['home', 'registry', 'operator token'],
      problems: [],
    });
    expect((await h.rows()).map((row) => [row.slug, row.state])).toEqual([['front-desk', 'ready']]);
    expect(readdirSync(join(h.home, 'receptionists'))).toEqual(['front-desk']);
    expect(await doctor(h, 'front-desk')).toMatchObject({ state: 'ready', levels: ['ok'] });
  });
});
