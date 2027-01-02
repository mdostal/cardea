// PANT-3021: adapters that are planned and not built yet. They are listed on every surface with the
// state `planned`, shown after the built ones in the wizard and never chosen: an
// answers file, `settings adapter` and a typed answer all refuse them with "planned, not built yet".
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import {
  HOST_CAPABILITY,
  PLANNED_ADAPTERS,
  plannedAdapter,
  plannedFor,
  plannedRefusal,
} from '../../src/adapters/planned.js';
import { PLANNED } from '../../src/capabilities.js';
import { createLinePrompter } from '../../src/cli/prompt.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { answerFor } from '../../src/wizard/options.js';
import { buildWizardPlan, fieldProblem, type PlanField } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { captureLogger } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { adapterCli, homeWith } from '../support/adapter-home.js';
import { applySpy, forbiddenPrompter, IDENTITY } from '../wizard/support.js';

const TOKEN = 'planned-adapters-token-placeholder';
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** What is planned today, by id. */
const PLANNED_IDS: readonly string[] = ['host.contabo', 'host.netcup', 'lookup.search'];

interface ListRow {
  capability: string;
  adapter: string | null;
  title: string | null;
  state: string;
  choose: string | null;
  about?: string;
}

const registry = createAdapterMechanism({ env: {} }).registry;

describe('PANT-3021: the planned list', () => {
  it('names every studied option with its plain label and one line, and no ticket number', () => {
    expect(PLANNED_ADAPTERS.map((entry) => entry.id).sort()).toEqual(PLANNED_IDS);
    expect(new Set(PLANNED_ADAPTERS.map((entry) => entry.id)).size).toBe(PLANNED_ADAPTERS.length);
    for (const entry of PLANNED_ADAPTERS) {
      expect(entry.id, entry.id).toBe(`${entry.capability}.${entry.id.split('.')[1]}`);
      expect(JSON.stringify(entry), entry.id).not.toMatch(/[A-Z]+-\d+/);
      // Plain words (PANT-2740): the label is not the id, and says what it is in a line.
      expect(entry.label, entry.id).not.toBe(entry.id);
      expect(entry.label, entry.id).not.toMatch(/_|^[a-z-]+\.[a-z-]+$/);
      expect(entry.about.length, entry.id).toBeGreaterThan(20);
    }
    // Every carrier from docs/research/carriers.md is built (PANT-3025, PANT-3026, PANT-3027).
    expect(plannedFor('numbers')).toEqual([]);
    expect(plannedFor(HOST_CAPABILITY)).toHaveLength(2);
  });

  it('a planned entry has no factory, and a planned id that is also built fails', () => {
    const built = new Set<string>(ADAPTERS.map((adapter) => adapter.id));
    const registered = new Set<string>(registry.capabilities.flatMap((c) => registry.byCapability(c).map((a) => a.id)));
    for (const entry of PLANNED_ADAPTERS) {
      expect(entry, entry.id).not.toHaveProperty('create');
      expect(built.has(entry.id), `${entry.id} is built: delete its entry from adapters/planned.ts`).toBe(false);
      expect(registered.has(entry.id), `${entry.id} is registered: delete its entry from adapters/planned.ts`).toBe(
        false,
      );
      expect(registry.get(entry.id as `${string}.${string}`), entry.id).toBeUndefined();
    }
  });
});

describe('PANT-3021: adapters list shows them on the CLI, API and MCP', () => {
  const assertListed = (rows: ListRow[], capabilities: string[]) => {
    expect(capabilities).toContain(HOST_CAPABILITY);
    expect(capabilities.at(-1)).toBe(HOST_CAPABILITY);
    for (const entry of PLANNED_ADAPTERS) {
      const row = rows.find((candidate) => candidate.adapter === entry.id);
      expect(row, entry.id).toEqual({
        capability: entry.capability,
        adapter: entry.id,
        title: entry.label,
        state: PLANNED,
        choose: null,
        about: entry.about,
      });
    }
    // After the built ones of their capability.
    const hosts = rows.filter((row) => row.capability === HOST_CAPABILITY).map((row) => row.state);
    const firstPlanned = hosts.indexOf(PLANNED);
    expect(firstPlanned).toBeGreaterThan(0);
    expect(hosts.slice(0, firstPlanned).every((state) => state !== PLANNED)).toBe(true);
    expect(hosts.slice(firstPlanned).every((state) => state === PLANNED)).toBe(true);
    // Every carrier is built: no numbers row is planned.
    expect(rows.filter((row) => row.capability === 'numbers' && row.state === PLANNED)).toEqual([]);
  };

  it('on the CLI, with one capability filter', async () => {
    const cli = adapterCli(await homeWith('studio'));
    const all = await cli.run('adapters', 'list', '--json');
    expect(all.code).toBe(0);
    const listing = JSON.parse(all.out) as { capabilities: string[]; adapters: ListRow[] };
    assertListed(listing.adapters, listing.capabilities);

    const host = JSON.parse((await cli.run('adapters', 'list', '--capability', 'host', '--json')).out) as {
      capabilities: string[];
      adapters: ListRow[];
    };
    expect(host.capabilities).toEqual(['host']);
    expect(host.adapters.map((row) => row.adapter)).toEqual([
      'host.ovh-us',
      'host.hetzner',
      'host.ionos',
      'host.vultr',
      'host.digitalocean',
      ...plannedFor('host').map((entry) => entry.id),
    ]);

    // In words, the state is on the line.
    const words = await cli.run('adapters', 'list', '--capability', 'numbers');
    expect(words.out).toMatch(/SignalWire/);
    expect(words.out).toMatch(/Telnyx/);
    expect(words.out).toMatch(/Bandwidth/);
    expect(words.out).toMatch(/Sinch/);
    expect(words.out).toMatch(/SIP trunk/);
    expect(words.out).not.toMatch(/planned/);
    const hostWords = await cli.run('adapters', 'list', '--capability', 'host');
    expect(hostWords.out).toMatch(/planned/);
    expect(hostWords.out).not.toMatch(/PANT-/);
  });

  it('on the API and over MCP, the same rows', async () => {
    const cli = adapterCli(await homeWith('studio'));
    const home = await homeWith('studio');
    const services = cli.mechanism.services as never;
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home, services }),
    });
    await app.ready();
    const mcp = createMcpServer(operations, { home, services }, { scope: 'full' });
    try {
      const api = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/adapters.list',
        headers: bearer(TOKEN),
        payload: {},
      });
      expect(api.statusCode).toBe(200);
      const { data } = JSON.parse(api.body) as { data: { capabilities: string[]; adapters: ListRow[] } };
      assertListed(data.adapters, data.capabilities);

      const viaMcp = await mcp.callTool('adapters.list', {});
      const text = JSON.stringify(viaMcp);
      for (const entry of PLANNED_ADAPTERS) {
        expect(text, entry.id).toContain(entry.id);
        expect(text, entry.id).toContain(entry.about);
      }
      expect(text).toContain('planned');
    } finally {
      await mcp.close();
      await app.close();
    }
  });

  it('`adapters show` of a planned id says it is planned', async () => {
    const cli = adapterCli(await homeWith('studio'));
    const shown = await cli.run('adapters', 'show', 'host.netcup');
    expect(shown.code).toBe(1);
    expect(shown.err).toContain('planned, not built yet');
  });
});

describe('PANT-3021: choosing a planned id is refused', () => {
  it('plannedRefusal names the label, by id or by the short name of a field', () => {
    expect(plannedRefusal('host.netcup')).toBe(
      'Netcup is planned, not built yet; it cannot be chosen until it is built.',
    );
    expect(plannedRefusal('netcup', 'host')).toContain('Netcup is planned, not built yet');
    expect(plannedRefusal('netcup')).toBeUndefined();
    expect(plannedRefusal('numbers.sip-trunk')).toBeUndefined();
    expect(plannedRefusal('sip-trunk', 'numbers')).toBeUndefined();
    expect(plannedRefusal('numbers.sinch')).toBeUndefined();
    expect(plannedRefusal('channel.phone-bandwidth')).toBeUndefined();
    expect(plannedRefusal('numbers.plivo')).toBeUndefined();
    expect(plannedRefusal(true)).toBeUndefined();
    expect(plannedAdapter('host.netcup')?.label).toBe('Netcup');
    // Built by PANT-3025, PANT-3026 and PANT-3027: no longer planned.
    expect(plannedAdapter('numbers.sip-trunk')).toBeUndefined();
    expect(plannedAdapter('numbers.bandwidth')).toBeUndefined();
    expect(plannedAdapter('numbers.sinch')).toBeUndefined();
  });

  it('`settings adapter` refuses before anything is asked, over every surface', async () => {
    const h = await settingsHome();
    const refused = await h.run(['settings', 'adapter', 'studio', 'host', 'host.netcup', '--yes']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('planned, not built yet');
    expect(refused.err).toContain('Netcup is planned, not built yet');
    // The operation refuses it once the input parses and before a prompt or an approval.
    const op = operations.get('settings.adapter');
    expect(op?.refuse?.({ slug: 'studio', capability: 'host', adapter: 'host.contabo' })).toContain(
      'Contabo is planned, not built yet',
    );
    // A built adapter, and none, pass.
    expect(op?.refuse?.({ slug: 'studio', capability: 'numbers', adapter: 'numbers.plivo' })).toBeUndefined();
    expect(op?.refuse?.({ slug: 'studio', capability: 'numbers', adapter: 'none' })).toBeUndefined();
    // The service refuses it too, whoever calls it.
    const direct = await h.service.setAdapter(
      h.home,
      { slug: 'studio' as never, capability: 'host', adapter: 'host.netcup' },
      { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' },
    );
    expect(direct).toMatchObject({ ok: false });
    expect(JSON.stringify(direct)).toContain('Netcup is planned, not built yet');
  });

  it('over the API and MCP the input is refused, so no approval is created', async () => {
    const cli = adapterCli(await homeWith('studio'));
    const home = await homeWith('studio');
    const services = cli.mechanism.services as never;
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home, services }),
    });
    await app.ready();
    const mcp = createMcpServer(operations, { home, services }, { scope: 'full' });
    const payload = { slug: 'studio', capability: 'host', adapter: 'host.netcup' };
    try {
      const api = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.adapter',
        headers: bearer(TOKEN),
        payload,
      });
      expect(api.statusCode).toBeGreaterThanOrEqual(400);
      expect(api.statusCode).toBeLessThan(500);
      expect(api.body).toContain('planned, not built yet');
      expect(api.body).toContain('Netcup is planned, not built yet');
      expect(api.body).not.toMatch(/pending|approval_required/i);
      const viaMcp = JSON.stringify(await mcp.callTool('settings.adapter', payload));
      expect(viaMcp).toContain('planned, not built yet');
      expect(viaMcp).toContain('Netcup is planned, not built yet');
      expect(viaMcp).not.toMatch(/pending/i);
    } finally {
      await mcp.close();
      await app.close();
    }
  });

  it('an answers file naming one is refused, and nothing is created', async () => {
    for (const [key, value, words] of [
      ['where.provider', 'host.netcup', 'planned, not built yet'],
      ['where.provider', 'host.netcup', 'planned, not built yet'],
    ] as const) {
      const spy = applySpy();
      const result = await runWizard({
        registry,
        scripted: true,
        answers: { ...IDENTITY, [key]: value },
        apply: spy.apply,
        prompter: forbiddenPrompter(),
      });
      expect(result.ok, `${key}=${value}`).toBe(false);
      const reason = result.ok ? '' : result.reason;
      expect(reason, `${key}=${value}`).toContain('planned, not built yet');
      expect(reason, `${key}=${value}`).toContain(words);
      expect(reason).toContain('Nothing was created.');
      expect(spy.calls).toHaveLength(0);
    }
  });
});

describe('PANT-3021: the wizard lists them after the built choices', () => {
  const phone = { 'phone.skip': false, 'reach.phone': true } as const;

  it('the carrier choice: seven built choices, and none planned', () => {
    const plan = buildWizardPlan(registry, presetOf(phone), phone);
    const field = plan.steps.flatMap((step) => step.fields).find((one) => one.name === 'reach.carrier') as PlanField;
    expect(field.choices).toEqual(['plivo', 'twilio', 'signalwire', 'telnyx', 'bandwidth', 'sinch', 'sip-trunk']);
    const options = field.options ?? [];
    expect(options.map((option) => option.label)).toEqual([
      'Plivo',
      'Twilio',
      'SignalWire',
      'Telnyx',
      'Bandwidth',
      'Sinch',
      'A SIP trunk (Commio, Flowroute, DIDWW, voip.ms, Plivo Zentrunk)',
    ]);
    expect(options.filter((option) => option.planned)).toEqual([]);
    expect(fieldProblem(field, 'sinch')).toBeUndefined();
    expect(fieldProblem(field, 'bandwidth')).toBeUndefined();
    expect(fieldProblem(field, 'telnyx')).toBeUndefined();
    expect(fieldProblem(field, 'sip-trunk')).toBeUndefined();
    expect(fieldProblem(field, 'plivo')).toBeUndefined();
    expect(answerFor(options, '3')).toBe('signalwire');
    expect(answerFor(options, 'SignalWire')).toBe('signalwire');
    expect(answerFor(options, '2')).toBe('twilio');
    expect(answerFor(options, '6')).toBe('sinch');
    expect(answerFor(options, '7')).toBe('sip-trunk');
  });

  it('the phone number provider choice of a one-capability run', () => {
    const preset = presetOf({ type: 'full' });
    const plan = buildWizardPlan(registry, preset, {}, 'numbers');
    const field = plan.steps.find((step) => step.id === 'adapters.numbers')?.fields[0] as PlanField;
    const labels = (field.options ?? []).map((option) => option.label);
    expect(labels).toContain('A SIP trunk company');
    expect(field.options?.some((option) => option.planned)).toBe(false);
    expect(field.choices?.some((choice) => choice.startsWith('numbers.') && plannedAdapter(choice))).toBe(false);
    // PANT-3025 built the SIP trunk: a choice now, no longer planned.
    expect(field.choices).toContain('numbers.sip-trunk');
    expect(fieldProblem(field, 'numbers.sip-trunk')).toBeUndefined();
    expect(fieldProblem(field, 'numbers.sinch')).toBeUndefined();
  });

  it('"Where it runs": this machine and your server, then the servers to rent', () => {
    const plan = buildWizardPlan(registry, presetOf({}), { 'where.skip': false, 'where.place': 'rent-server' });
    const place = plan.steps.find((step) => step.id === 'where.place')?.fields[0];
    expect(place?.choices).toEqual(['this-machine', 'own-server', 'rent-server']);
    const field = plan.steps.find((step) => step.id === 'where.provider')?.fields[0] as PlanField;
    expect(field.choices).toEqual(['host.ovh-us', 'host.hetzner', 'host.ionos', 'host.vultr', 'host.digitalocean']);
    expect((field.options ?? []).map((option) => option.label)).toEqual([
      'OVH (United States)',
      'Hetzner',
      'IONOS',
      'Vultr',
      'DigitalOcean',
      'Netcup',
      'Contabo',
    ]);
    expect(fieldProblem(field, 'host.netcup')).toContain('Netcup is planned, not built yet');
    expect(fieldProblem(field, 'host.ovh-us')).toBeUndefined();
  });

  it('the carrier choice at the terminal: seven numbered, nothing planned', async () => {
    const plan = buildWizardPlan(registry, presetOf(phone), phone);
    const field = plan.steps.flatMap((step) => step.fields).find((one) => one.name === 'reach.carrier') as PlanField;
    const input = new PassThrough();
    const output = new PassThrough();
    let screen = '';
    output.on('data', (chunk: Buffer) => {
      screen += chunk.toString('utf8');
    });
    input.end(['8', 'Twilio'].map((line) => `${line}\n`).join(''));
    const prompter = createLinePrompter({ input, output });
    expect(await prompter.ask(field, () => undefined)).toBe('twilio');
    expect(screen).toContain('  1. Plivo');
    expect(screen).toContain('  2. Twilio');
    expect(screen).toContain('  3. SignalWire');
    expect(screen).toContain('  4. Telnyx');
    expect(screen).toContain('  5. Bandwidth');
    expect(screen).toContain('  6. Sinch');
    expect(screen).toContain('  7. A SIP trunk');
    expect(screen).not.toContain('(planned');
    expect(screen).toContain('Choose one of the numbers 1 to 7.');
  });

  it('at the terminal they are listed unnumbered, and typing one is refused', async () => {
    const plan = buildWizardPlan(registry, presetOf({}), { 'where.skip': false, 'where.place': 'rent-server' });
    const field = plan.steps.find((step) => step.id === 'where.provider')?.fields[0] as PlanField;
    const input = new PassThrough();
    const output = new PassThrough();
    let screen = '';
    output.on('data', (chunk: Buffer) => {
      screen += chunk.toString('utf8');
    });
    input.end(['6', 'Netcup', 'host.netcup', '1'].map((line) => `${line}\n`).join(''));
    const prompter = createLinePrompter({ input, output });
    expect(await prompter.ask(field, () => undefined)).toBe('host.ovh-us');
    expect(screen).toContain('  1. OVH (United States)');
    expect(screen).toContain('  2. Hetzner');
    expect(screen).toContain('  3. IONOS');
    expect(screen).toContain('  4. Vultr');
    expect(screen).toContain('  5. DigitalOcean');
    expect(screen).toContain('  -  Netcup (planned)');
    expect(screen).not.toContain('  6. ');
    expect(screen).toContain('Netcup is planned, not built yet');
  });
});
