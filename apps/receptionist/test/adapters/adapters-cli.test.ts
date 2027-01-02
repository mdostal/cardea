// `cardea adapters list|show|check` over the real adapter services (B4.7, B4.10, B4.26), the
// cross-story cases of B4.3 and B4.16, and the `adapter_selected` audit row (B4.34).
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AdapterDescriptor, ResolverChoice } from '@cardea/conversation';
import { ENGINE_CAPABILITY_IDS } from '@cardea/conversation';
import { toyAdapter } from '@cardea/conversation/testing';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ADAPTERS } from '../../src/adapters/index.js';
import { secretsLocal } from '../../src/adapters/secrets-local.js';
import {
  APPLICATION_CAPABILITY_IDS,
  CAN_BE_CHOSEN,
  CAPABILITY_IDS,
  NOT_AVAILABLE,
  PLANNED,
} from '../../src/capabilities.js';
import { chooseAdapter } from '../../src/core/adapters.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { Logger } from '../../src/log/logger.js';
import { ALL_OPERATIONS, operations } from '../../src/operations/index.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { HomePath, Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { makeHome, onCleanup } from '../store/fixtures.js';
import { adapterCli, envName, homeWith, readSecretsEnv, writeSecretsEnv } from '../support/adapter-home.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-probe-value-0001';
const INSTALL_VALUE = 'placeholder-install-value-0002';
const STUDIO_PROBE = 'studio/secrets.local/PROBE';
const INSTALL_PROBE = '_install/secrets.local/PROBE';

interface ListRow {
  capability: string;
  adapter: string | null;
  title: string | null;
  state: string;
  choose: string | null;
}

async function list(cli: ReturnType<typeof adapterCli>): Promise<{ capabilities: string[]; adapters: ListRow[] }> {
  const result = await cli.run('adapters', 'list', '--json');
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
  return JSON.parse(result.out);
}

const rowsOf = (rows: ListRow[], capability: string) => rows.filter((row) => row.capability === capability);

/** A toy capability beside the eleven, with `toy.two` active and `toy.one` configured beside it. */
const TOY_CHOOSE = 'cardea settings wizard <slug> toy';
const TOY_CAPABILITIES = [...CAPABILITY_IDS, 'toy'];
const toyChoice = (_scopeId: string, capability: string): ResolverChoice | null =>
  capability === 'toy' ? { adapterId: 'toy.two', settings: {}, revision: 1, sideBySide: { 'toy.one': {} } } : null;

async function auditRows(home: HomePath, slug: string): Promise<Record<string, unknown>[]> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  try {
    const store = await stores.get(slug as Slug);
    return await store.all<Record<string, unknown>>(
      "select kind, actor, receptionist_id, session_id, adapter_id from audit_log where kind = 'adapter_selected' order by at, session_id",
    );
  } finally {
    await stores.closeAll();
    await registry.close();
  }
}

describe('cardea adapters (B4.7, B4.10, B4.26)', () => {
  it('lists every capability', async () => {
    const cli = adapterCli(await homeWith('studio'));
    const { capabilities, adapters } = await list(cli);

    expect(capabilities).toHaveLength(26);
    expect(capabilities).toEqual(CAPABILITY_IDS);
    // Every capability appears, and secrets and memory have defaults.
    for (const capability of capabilities) expect(rowsOf(adapters, capability).length, capability).toBeGreaterThan(0);
    expect(rowsOf(adapters, 'secrets')).toEqual([
      { capability: 'secrets', adapter: 'secrets.local', title: 'Local secrets', state: 'active', choose: null },
    ]);
    for (const row of adapters.filter((r) => r.capability !== 'secrets' && r.capability !== 'memory')) {
      // Registered is choosable: only a capability with no adapter is called not available, and one
      // that is planned and not built yet is called planned (PANT-3021), whatever the capability.
      const expected = row.adapter === null ? NOT_AVAILABLE : row.state === PLANNED ? PLANNED : CAN_BE_CHOSEN;
      expect(row.state, `${row.capability} ${row.adapter}`).toBe(expected);
      expect(row.choose === null, `${row.capability} ${row.adapter}`).toBe(
        row.adapter === null || row.state === PLANNED,
      );
    }
    expect(adapters.filter((r) => r.state === NOT_AVAILABLE).map((r) => r.capability)).toEqual(['email']);
    expect(Object.fromEntries(adapters.map((r) => [r.adapter, r.choose]))).toMatchObject({
      'llm.openai': 'cardea settings wizard <slug> llm',
      'calendar.google': 'cardea settings wizard <slug> calendar',
      'channel.phone-twilio': 'cardea settings wizard <slug> channel',
      'channel.meet-browser': 'cardea meetings joiners add <slug> channel.meet-browser',
      'channel.meet-hosted': 'cardea meetings joiners add <slug> channel.meet-hosted',
      'meeting_transcript.google-meet': 'cardea meetings joiners add <slug> meeting_transcript.google-meet',
      'channel.slack': 'cardea channels connect <slug> channel.slack',
      'channel.a2a': 'cardea channels connect <slug> channel.a2a',
    });
    expect(NOT_AVAILABLE).toBe('not available in this version');
    // A capability with no adapter in this build still has its row.
    expect(rowsOf(adapters, 'email')).toEqual([
      { capability: 'email', adapter: null, title: null, state: NOT_AVAILABLE, choose: null },
    ]);
    // PANT-2932: speech to text has its first adapter.
    expect(rowsOf(adapters, 'stt')).toEqual([
      {
        capability: 'stt',
        adapter: 'stt.deepgram',
        title: 'Deepgram speech to text',
        state: CAN_BE_CHOSEN,
        choose: 'cardea settings wizard <slug> stt',
      },
      {
        capability: 'stt',
        adapter: 'stt.google',
        title: 'Google speech to text',
        state: CAN_BE_CHOSEN,
        choose: 'cardea settings wizard <slug> stt',
      },
    ]);
    expect(rowsOf(adapters, 'memory')).toEqual([
      { capability: 'memory', adapter: 'memory.builtin', title: 'Built-in memory', state: 'active', choose: null },
      {
        capability: 'memory',
        adapter: 'memory.mcp',
        title: 'MCP memory server',
        state: 'alternative',
        choose: 'cardea settings wizard <slug> memory',
      },
      {
        capability: 'memory',
        adapter: 'memory.mnemosyne',
        title: 'Mnemosyne',
        state: 'alternative',
        choose: 'cardea settings wizard <slug> memory',
      },
    ]);

    // Every adapter of the static list is shown under its own capability.
    expect(
      adapters
        .filter((r) => r.adapter !== null && r.state !== PLANNED)
        .map((r) => r.adapter)
        .sort(),
    ).toEqual(ADAPTERS.map((a) => a.id).sort());
    for (const adapter of ADAPTERS) {
      expect(rowsOf(adapters, adapter.capability).map((r) => r.adapter)).toContain(adapter.id);
    }

    const plain = await cli.run('adapters', 'list');
    expect(plain.code).toBe(0);
    expect(plain.out).toMatch(
      /^capabilities: secrets, memory, llm, stt, tts, channel, numbers, voice_runtime, calendar, booking, email, translation, room_sound, embeddings, notes_source, meeting_transcript, storage, character, outreach_check, contacts_sink, crm, contact_check, lookup, phone_agent, send_approvals, host$/m,
    );
    expect(plain.out).toMatch(/^secrets\s+secrets\.local\s+Local secrets\s+active(\s+-)+$/m);
    expect(plain.out).toMatch(/^email\s+-\s+-\s+not available in this version(\s+-)+$/m);
    expect(plain.out).toMatch(/^stt\s+stt\.deepgram\s+.+\s+can be chosen\s+cardea settings wizard <slug> stt(\s+-)+$/m);
    expect(plain.out).toMatch(/^memory\s+memory\.builtin\s+Built-in memory\s+active(\s+-)+$/m);
    expect(plain.out).toMatch(/^llm\s+llm\.openai\s+.+\s+can be chosen\s+cardea settings wizard <slug> llm(\s+-)+$/m);

    // With `secrets.local` alone, as the mechanism first shipped: every other capability has nothing.
    const only = await list(adapterCli(await homeWith('studio'), { adapters: [secretsLocal] }));
    // Planned entries are listed whatever the build holds (PANT-3021); they are no adapter of the build.
    expect(only.adapters.filter((r) => r.state !== PLANNED)).toHaveLength(26);
    expect(only.adapters.filter((r) => r.state === NOT_AVAILABLE).map((r) => r.capability)).toEqual(
      CAPABILITY_IDS.filter((id) => id !== 'secrets'),
    );
  });

  it('lists side-by-side alternatives under their capability', async () => {
    const home = await homeWith('studio');
    const cli = adapterCli(home, {
      capabilities: TOY_CAPABILITIES,
      adapters: [secretsLocal, toyAdapter('toy.one'), toyAdapter('toy.two')],
      choose: toyChoice,
    });
    const { adapters } = await list(cli);
    expect(rowsOf(adapters, 'toy')).toEqual([
      { capability: 'toy', adapter: 'toy.one', title: 'Toy toy.one', state: 'alternative', choose: TOY_CHOOSE },
      { capability: 'toy', adapter: 'toy.two', title: 'Toy toy.two', state: 'active', choose: null },
    ]);

    const plain = await cli.run('adapters', 'list');
    expect(plain.out).toMatch(
      /^toy\s+toy\.one\s+Toy toy\.one\s+alternative\s+cardea settings wizard <slug> toy(\s+-)*$/m,
    );
    expect(plain.out).toMatch(/^toy\s+toy\.two\s+Toy toy\.two\s+active(\s+-)+$/m);

    // The resolver hands out the active one only.
    const runtime = cli.mechanism.open(home);
    onCleanup(() => runtime.close());
    expect(await runtime.resolver.get('studio', 'toy')).toMatchObject({ ok: true, adapterId: 'toy.two' });
  });

  it('reserved capability ids are the agreed ones', async () => {
    expect([...APPLICATION_CAPABILITY_IDS]).toEqual([
      'channel',
      'numbers',
      'voice_runtime',
      'calendar',
      'booking',
      'email',
      'translation',
      'room_sound',
      'embeddings',
      'notes_source',
      'meeting_transcript',
      'storage',
      'character',
      'outreach_check',
      'contacts_sink',
      'crm',
      'contact_check',
      'lookup',
      'phone_agent',
      'send_approvals',
      'host',
    ]);
    expect([...CAPABILITY_IDS]).toEqual([...ENGINE_CAPABILITY_IDS, ...APPLICATION_CAPABILITY_IDS]);
    expect([...CAPABILITY_IDS]).toEqual([
      'secrets',
      'memory',
      'llm',
      'stt',
      'tts',
      'channel',
      'numbers',
      'voice_runtime',
      'calendar',
      'booking',
      'email',
      'translation',
      'room_sound',
      'embeddings',
      'notes_source',
      'meeting_transcript',
      'storage',
      'character',
      'outreach_check',
      'contacts_sink',
      'crm',
      'contact_check',
      'lookup',
      'phone_agent',
      'send_approvals',
      'host',
    ]);
    expect(new Set(CAPABILITY_IDS).size).toBe(26);
    expect(CAPABILITY_IDS).not.toContain('calls');
    expect(CAPABILITY_IDS).not.toContain('meetings');
    expect(Object.isFrozen(CAPABILITY_IDS)).toBe(true);

    const { capabilities, adapters } = await list(adapterCli(await homeWith('studio')));
    expect(capabilities).not.toContain('calls');
    expect(capabilities).not.toContain('meetings');
    for (const id of APPLICATION_CAPABILITY_IDS) {
      const rows = rowsOf(adapters, id);
      expect(rows.length, id).toBeGreaterThan(0);
      for (const row of rows)
        expect(row.state, `${id} ${row.adapter}`).toBe(
          row.adapter === null ? NOT_AVAILABLE : row.state === PLANNED ? PLANNED : CAN_BE_CHOSEN,
        );
    }

    // The registry refuses an adapter of an id that is not one of the twelve.
    for (const gone of ['calls', 'meetings']) {
      const adapter = { ...toyAdapter('toy.x'), capability: gone, id: `${gone}.x` } as AdapterDescriptor<string>;
      expect(() => createAdapterMechanism({ env: {}, adapters: [secretsLocal, adapter] })).toThrow(
        new RegExp(`adapter ${gone}\\.x: capability ${gone} is not declared`),
      );
    }
  });

  it('check performs a probe round trip', async () => {
    const home = await homeWith('studio');
    const head = '# kept\nCARDEA_OPERATOR_TOKEN=placeholder\n';
    writeSecretsEnv(home, {}, head);
    const cli = adapterCli(home);

    const result = await cli.run('adapters', 'check', 'studio', 'secrets', '--json');
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toEqual({
      receptionist: 'studio',
      capability: 'secrets',
      adapter: 'secrets.local',
      status: 'ok',
      probe: 'ok',
      findings: [
        // The adapter's own doctor, then the round trip.
        { level: 'ok', message: 'secrets.local: ready (no PROBE secret set)' },
        { level: 'ok', message: 'secrets.local: PROBE was set, read back and deleted' },
      ],
    });
    // Resolved through the resolver: the adapter's own directory exists, private.
    const dir = join(home, 'receptionists', 'studio', 'adapters', 'secrets.local');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // Only the probe name was written and deleted: every other line is as it was.
    expect(readSecretsEnv(home)).toBe(head);
    expect(statSync(join(home, SECRETS_FILE)).mode & 0o777).toBe(0o600);

    // A value the receptionist already had is put back, and an install default is never touched.
    writeSecretsEnv(home, { [STUDIO_PROBE]: VALUE, [INSTALL_PROBE]: INSTALL_VALUE }, head);
    const kept = await cli.run('adapters', 'check', 'studio', 'secrets');
    expect(kept.code).toBe(0);
    expect(kept.out).toMatch(/^probe: ok$/m);
    expect(kept.out).toContain('secrets.local: the PROBE secret is set');
    expect(readSecretsEnv(home).split('\n').sort()).toEqual(
      [...head.split('\n'), `${envName(INSTALL_PROBE)}=${INSTALL_VALUE}`, `${envName(STUDIO_PROBE)}=${VALUE}`].sort(),
    );
    expect(kept.out + kept.err).not.toContain(VALUE);
    expect(kept.out + kept.err).not.toContain(INSTALL_VALUE);

    // The value is set before it is read back and deleted afterwards: a PROBE in the environment
    // hides the written line, so the read-back differs, the check fails naming the fix, and the
    // written line is gone again.
    writeSecretsEnv(home, {}, head);
    const shadowed = await adapterCli(home, { env: { [envName(STUDIO_PROBE)]: VALUE } }).run(
      'adapters',
      'check',
      'studio',
      'secrets',
    );
    expect(shadowed.code).toBe(1);
    expect(shadowed.out).toBe('');
    expect(shadowed.err).toMatch(/^error: secrets\.local: the value written to PROBE was not the value read back/m);
    expect(shadowed.err).toMatch(/unset it and run the check again/);
    expect(shadowed.err).not.toContain(VALUE);
    expect(readSecretsEnv(home)).toBe(head);

    // A capability the receptionist has no adapter for is "not set", with the command that sets it.
    const none = await cli.run('adapters', 'check', 'studio', 'llm');
    expect(none.code).toBe(0);
    expect(none.out).toMatch(/^adapter: -\nstatus: not set for this receptionist\nprobe: skipped$/m);
    expect(none.out).toMatch(/^note\s+studio has no llm adapter\s+Run cardea settings wizard studio llm$/m);
    // One this build has no adapter for is "not available". Neither is an error.
    const absent = await cli.run('adapters', 'check', 'studio', 'email');
    expect(absent.code).toBe(0);
    expect(absent.out).toBe(
      'receptionist: studio\ncapability: email\nadapter: -\nstatus: not available in this version\nprobe: skipped\nfindings: none\n',
    );
    expect(existsSync(join(home, 'receptionists', 'studio', 'adapters', 'llm.openai'))).toBe(false);

    // Problems the operator can fix are named.
    const missing = await cli.run('adapters', 'check', 'nobody', 'secrets');
    expect(missing).toMatchObject({ code: 1, err: 'error: no receptionist nobody; check cardea receptionist list\n' });
    const unknown = await cli.run('adapters', 'check', 'studio', 'calls');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/^error: "calls" is not a capability; choose one of: secrets, memory, /);
  });

  it('check on a home that was never initialised changes nothing', async () => {
    const home = makeHome();
    const result = await adapterCli(home).run('adapters', 'check', 'studio', 'secrets');
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/holds no Cardea instance; run cardea init/);
    expect(existsSync(join(home, 'instance.db'))).toBe(false);
    expect(existsSync(join(home, SECRETS_FILE))).toBe(false);
  });

  it('show prints what an adapter declares and never a value', async () => {
    const home = await homeWith('studio');
    writeSecretsEnv(home, { [STUDIO_PROBE]: VALUE, [INSTALL_PROBE]: INSTALL_VALUE });
    const cli = adapterCli(home, { env: { [envName('studio/numbers.twilio/AUTH_TOKEN')]: VALUE } });

    const shown = await cli.run('adapters', 'show', 'secrets.local', '--json');
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.out)).toEqual({
      adapter: 'secrets.local',
      capability: 'secrets',
      title: 'Local secrets',
      summary: secretsLocal.summary,
      firstParty: true,
      settingsVersion: 1,
      settings: [],
      declared: [
        { name: 'PROBE', purpose: secretsLocal.secrets[0]?.purpose, required: false, receptionistOnly: false },
      ],
      wizardSteps: [{ step: 'secrets-local-info', title: 'Secrets are kept on this machine', fields: [] }],
      doctor: 'An offline check, run by cardea doctor and by cardea adapters check.',
      next: 'cardea adapters check <slug> secrets',
    });

    const twilio = await cli.run('adapters', 'show', 'numbers.twilio', '--json');
    const details = JSON.parse(twilio.out);
    expect(details.settings).toEqual([
      { field: 'country', type: 'string', required: false },
      { field: 'numberId', type: 'string', required: false },
      { field: 'e164', type: 'string', required: false },
    ]);
    expect(details.declared.map((d: { name: string }) => d.name)).toEqual(['ACCOUNT_SID', 'AUTH_TOKEN']);
    expect(details.declared.every((d: { receptionistOnly: boolean }) => d.receptionistOnly)).toBe(true);
    expect(details.wizardSteps.map((s: { step: string }) => s.step)).toEqual(['account', 'number']);

    // Every adapter of the build can be shown, and no output holds a stored value.
    let printed = shown.out + twilio.out;
    for (const adapter of ADAPTERS) {
      const plain = await cli.run('adapters', 'show', adapter.id);
      expect(plain.code, adapter.id).toBe(0);
      expect(plain.out).toContain(`adapter: ${adapter.id}`);
      printed += plain.out + plain.err;
    }
    expect(printed).not.toContain(VALUE);
    expect(printed).not.toContain(INSTALL_VALUE);

    const missing = await cli.run('adapters', 'show', 'secrets.vault');
    expect(missing).toMatchObject({
      code: 1,
      out: '',
      err: 'error: There is no adapter secrets.vault; run cardea adapters list.\n',
    });
    const bad = await cli.run('adapters', 'show', '../secrets');
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/^error: <adapter>: an adapter id looks like secrets\.local/);
  });

  it('doctor lists install-default use', async () => {
    const home = await homeWith('studio', 'personal');
    // `personal` has its own value; `studio` falls back to the install default.
    writeSecretsEnv(home, { 'personal/secrets.local/PROBE': VALUE });
    const env = { [envName(INSTALL_PROBE)]: INSTALL_VALUE };
    const cli = adapterCli(home, { env });

    const findings = await cli.mechanism.doctor(home);
    expect(findings).toHaveLength(5);
    expect(
      findings
        .filter((f) => f.adapter === 'memory.builtin')
        .map((f) => f.receptionist)
        .sort(),
    ).toEqual(['personal', 'studio']);
    expect(findings.filter((f) => f.adapter === 'secrets.local' && f.receptionist === 'studio')).toEqual([
      {
        receptionist: 'studio',
        adapter: 'secrets.local',
        level: 'ok',
        message: 'secrets.local: the PROBE secret is set',
      },
      {
        receptionist: 'studio',
        adapter: 'secrets.local',
        level: 'note',
        message: 'secrets.local: PROBE is read from the install default; studio has no value of its own',
      },
    ]);
    expect(findings.filter((f) => f.adapter === 'secrets.local' && f.receptionist === 'personal')).toEqual([
      {
        receptionist: 'personal',
        adapter: 'secrets.local',
        level: 'ok',
        message: 'secrets.local: the PROBE secret is set',
      },
    ]);
    expect(JSON.stringify(findings)).not.toContain(INSTALL_VALUE);
    expect(JSON.stringify(findings)).not.toContain(VALUE);

    // The same note shows in `adapters check`, and the install default is left as it was.
    const checked = await cli.run('adapters', 'check', 'studio', 'secrets');
    expect(checked.code).toBe(0);
    expect(checked.out).toMatch(
      /^note\s+secrets\.local: PROBE is read from the install default; studio has no value of its own$/m,
    );
    expect(checked.out).toMatch(/^status: ok$/m);
    expect(checked.out).not.toContain(INSTALL_VALUE);
    expect(readSecretsEnv(home)).toBe(`${envName('personal/secrets.local/PROBE')}=${VALUE}\n`);

    // A receptionist-only name never reads the install default, so it is never listed.
    const strict: AdapterDescriptor<string> = {
      ...toyAdapter('toy.strict'),
      secrets: [{ name: 'API_KEY', purpose: 'A toy value.', required: false, receptionistOnly: true }],
    };
    const strictCli = adapterCli(home, {
      env: { [envName('_install/toy.strict/API_KEY')]: INSTALL_VALUE },
      capabilities: TOY_CAPABILITIES,
      adapters: [secretsLocal, strict],
      choose: (_scope, capability) =>
        capability === 'toy' ? { adapterId: 'toy.strict', settings: {}, revision: 1 } : null,
    });
    const strictFindings = await strictCli.mechanism.doctor(home);
    expect(
      strictFindings
        .filter((f) => f.adapter === 'toy.strict')
        .sort((a, b) => b.receptionist.localeCompare(a.receptionist)),
    ).toEqual([
      { receptionist: 'studio', adapter: 'toy.strict', level: 'ok', message: 'toy.strict is ready' },
      { receptionist: 'personal', adapter: 'toy.strict', level: 'ok', message: 'toy.strict is ready' },
    ]);
  });

  it('no command changes the secrets adapter', async () => {
    const home = await homeWith('studio');
    // This version's choice names `secrets.local` for `secrets` and nothing else, for any receptionist.
    for (const scope of ['studio', 'personal', '_install']) {
      expect(chooseAdapter(scope, 'secrets')).toEqual({ adapterId: 'secrets.local', settings: {}, revision: 1 });
      for (const capability of CAPABILITY_IDS.filter((id) => id !== 'secrets')) {
        if (scope === '_install' && capability === 'memory')
          expect(chooseAdapter(scope, capability)).toMatchObject({ adapterId: 'memory.builtin' });
        else expect(chooseAdapter(scope, capability)).toBeNull();
      }
    }

    // A second secrets adapter beside it, a choice that names it and an environment that names it:
    // `secrets` still resolves to `secrets.local`.
    const other: AdapterDescriptor<string> = { ...secretsLocal, id: 'secrets.other', title: 'Other secrets' };
    const cli = adapterCli(home, {
      env: { CARDEA_SECRETS_ADAPTER: 'secrets.other', CARDEA_ADAPTER_SECRETS: 'secrets.other' },
      adapters: [other, ...ADAPTERS],
      choose: () => ({ adapterId: 'secrets.other', settings: {}, revision: 2 }),
    });
    const secretsRows = async () => rowsOf((await list(cli)).adapters, 'secrets');
    const expected = [
      { capability: 'secrets', adapter: 'secrets.other', title: 'Other secrets', state: 'alternative', choose: null },
      { capability: 'secrets', adapter: 'secrets.local', title: 'Local secrets', state: 'active', choose: null },
    ];
    expect(await secretsRows()).toEqual(expected);

    // Every command of the adapters group runs, and the active secrets adapter is the same afterwards.
    expect((await cli.run('adapters', 'show', 'secrets.other')).code).toBe(0);
    const checked = await cli.run('adapters', 'check', 'studio', 'secrets', '--json');
    expect(JSON.parse(checked.out)).toMatchObject({ adapter: 'secrets.local', probe: 'ok' });
    expect(await secretsRows()).toEqual(expected);
    const runtime = cli.mechanism.open(home);
    onCleanup(() => runtime.close());
    expect(await runtime.resolver.get('studio', 'secrets')).toMatchObject({ ok: true, adapterId: 'secrets.local' });
    expect(await runtime.resolver.get('studio', 'secrets', { sessionId: 'session-1' })).toMatchObject({
      ok: true,
      adapterId: 'secrets.local',
    });

    // The adapter operations only read. Three inputs name an adapter: the id `adapters.show` displays,
    // the one `settings.adapter` switches to, which refuses the secrets capability
    // (test/settings/validation.test.ts > "an adapter not in that capability"), and the one
    // `settings.wizard` reconfigures a capability with, which refuses `secrets` by name
    // (test/wizard/apply.test.ts > "single-capability wizard touches only that capability").
    // Both writers take the admin scope.
    for (const name of ['adapters.list', 'adapters.show', 'adapters.check']) {
      expect(operations.get(name)?.scopes, name).toEqual(['read']);
    }
    const taking = ALL_OPERATIONS.filter((operation) => {
      const json = z.toJSONSchema(operation.input, { io: 'input', unrepresentable: 'any' }) as {
        properties?: Record<string, unknown>;
      };
      return Object.keys(json.properties ?? {}).some((field) => /adapter/i.test(field));
    }).map((operation) => operation.name);
    // The channels operations take a text channel's id and refuse an adapter of any other capability
    // (test/settings/channels.test.ts); they can never name the secrets adapter. Nor can a meeting joiner.
    expect(taking).toEqual([
      'adapters.show',
      'settings.adapter',
      'settings.wizard',
      'channels.connect',
      'channels.audience',
      'channels.disconnect',
      'meetings.joiners.add',
      'meetings.joiners.remove',
      'character.import',
    ]);
    for (const name of ['meetings.joiners.add', 'meetings.joiners.remove']) {
      const named = (adapter: string) => operations.get(name)?.input.safeParse({ slug: 'studio', adapter }).success;
      expect([named('secrets.local'), named('channel.example')], name).toEqual([false, true]);
    }
    for (const name of ['settings.adapter', 'settings.wizard']) {
      expect(operations.get(name)?.scopes, name).toEqual(['admin']);
    }
  });

  it('each selection is written as an adapter_selected audit row', async () => {
    const home = await homeWith('studio', 'personal');
    const warn = vi.fn();
    const mechanism = createAdapterMechanism({ env: {}, logger: { warn } as unknown as Logger });
    const runtime = mechanism.open(home);
    onCleanup(() => runtime.close());

    // A get without a session selects nothing; each get with one is one row.
    expect(await runtime.resolver.get('studio', 'secrets')).toMatchObject({ ok: true });
    expect(await runtime.resolver.get('studio', 'secrets', { sessionId: 'session-0001' })).toMatchObject({ ok: true });
    expect(await runtime.resolver.get('studio', 'secrets', { sessionId: 'session-0002' })).toMatchObject({ ok: true });
    expect(await runtime.resolver.get('personal', 'secrets', { sessionId: 'session-0003' })).toMatchObject({
      ok: true,
    });
    // A session id that is not an id is refused by the audit writer; resolution still succeeds.
    expect(await runtime.resolver.get('studio', 'secrets', { sessionId: 'not an id\nsecond line' })).toMatchObject({
      ok: true,
      adapterId: 'secrets.local',
    });
    await runtime.access.settled();
    await runtime.close();

    const registry = await openSystemStore(home);
    const ids = Object.fromEntries((await registry.listReceptionists()).map((row) => [row.slug, row.id]));
    await registry.close();
    const row = (slug: string, sessionId: string) => ({
      kind: 'adapter_selected',
      actor: 'system',
      receptionist_id: ids[slug],
      session_id: sessionId,
      adapter_id: 'secrets.local',
    });
    expect(await auditRows(home, 'studio')).toEqual([row('studio', 'session-0001'), row('studio', 'session-0002')]);
    expect(await auditRows(home, 'personal')).toEqual([row('personal', 'session-0003')]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('second line');
  });
});
