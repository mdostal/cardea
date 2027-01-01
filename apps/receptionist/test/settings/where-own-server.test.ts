// S11.09 (s11-where-it-runs): "your own server" with a reachable SSH host. Nothing moves until a person
// approves at the terminal; then Cardea is installed and started there, the settings arrive, no secret
// crosses in clear, and the operator listener's address is printed. The server is a fake SSH host whose
// disk is a folder in the test's scratch space; `cardea where receive` runs there for real.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { OVH } from '../../src/adapters/host/ovh-us.js';
import { TotalAboveApproved } from '../../src/contracts/host.js';
import { withApprovalsStore } from '../../src/control/approvals/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { systemdUnit, userService } from '../../src/service-manager/index.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SERVICE_UNIT, UNIT_FILES } from '../../src/where/service.js';
import { createWhereServices } from '../../src/where/services.js';
import { type FakeHost, fakeHost } from '../support/fake-host.js';
import { fakeOvh, KEYS, service } from '../support/fake-ovh.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { fakeServer, SERVER, whereHome } from './where-harness.js';

/** What the test hands over as scripts/install-server. */
const INSTALLER = '#!/usr/bin/env bash\n# install-server (test)\n';
/** An invented carrier key, typed at setup on this machine; it must never reach the server. */
const HANDED = 'test-account-key-0000-never-on-the-server';

/** The JSON `cardea approve --json` prints after the pending approval it shows. */
function approvedJson(out: string) {
  return JSON.parse(out.slice(out.indexOf('\n{') + 1));
}

async function serverRows(home: HomePath) {
  const registry = await openSystemStore(home);
  try {
    return (await registry.listReceptionists()).map(({ slug, state }) => ({ slug, state }));
  } finally {
    await registry.close();
  }
}

/** Sets up `studio` with a carrier key, choosing "your own server"; returns the pending approval's id. */
async function setUpForServer(h: ReturnType<typeof whereHome>): Promise<string> {
  const made = await h.services.initInstance(
    h.home,
    request(
      { ...alphaAnswers('studio'), 'where.place': 'own-server', 'where.ssh_host': SERVER },
      { [ACCOUNT_KEY]: Secret.of(HANDED) },
    ),
  );
  expect(made).toMatchObject({ ok: true });
  const notes = made.ok ? (made.where ?? []) : [];
  const id = notes.join('\n').match(/cardea approve (\S+)/)?.[1];
  expect(id).toBeDefined();
  return id ?? '';
}

describe('S11.09 your own server', () => {
  it('moves only when approved at the terminal: installed, started, settings there, no secret in clear', async () => {
    const remote = fakeServer();
    const h = whereHome({ remote: remote.host });
    const id = await setUpForServer(h);

    // Before the approval nothing has reached the server, and the receptionist answers here.
    expect(remote.host.calls).toEqual([]);
    const pending = await withApprovalsStore(h.home, (store) => store.listPending());
    expect(pending).toMatchObject([{ id, operation: 'where.move', receptionistSlug: 'studio' }]);
    expect(pending[0]?.summary).toContain(`Move receptionist studio to ${SERVER}`);

    // A person approves at the terminal.
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    expect(approved.code).toBe(0);
    const { output } = approvedJson(approved.out);
    // The operator listener's address and the way to reach it are printed.
    expect(approved.out).toContain(`http://127.0.0.1:8752 on ${SERVER}`);
    expect(output.reach).toBe(`ssh -N -L 18752:127.0.0.1:8752 ${SERVER}, then http://127.0.0.1:18752/ui/`);

    // Installed: the source copied and built with the server's Node, then the service started.
    expect(remote.host.calls[0]?.argv[2]).toContain('node_version=');
    const scripts = remote.host.calls.map((call) => call.argv[2] ?? '');
    expect(scripts.some((s) => s.includes('npm ci --ignore-scripts'))).toBe(true);
    expect(remote.host.calls.map((call) => call.argv.join(' '))).toEqual(
      expect.arrayContaining(
        [userService.reload(), userService.enable(SERVICE_UNIT), userService.restart(SERVICE_UNIT)].map((argv) =>
          argv.join(' '),
        ),
      ),
    );
    const unit = remote.host.files.get(UNIT_FILES.systemd) ?? '';
    expect(unit).toContain('Environment=CARDEA_HOME=%h/.local/share/cardea/home');
    expect(unit).toBe(
      systemdUnit({
        home: '%h/.local/share/cardea/home',
        node: '/usr/local/bin/node',
        cli: '%h/.local/share/cardea/app/apps/receptionist/dist/cli/main.js',
      }),
    );

    // The settings arrived: studio is there, blocked until its key is typed in on the server.
    expect(await serverRows(remote.home)).toEqual([{ slug: 'studio', state: 'blocked' }]);
    expect(output).toMatchObject({
      receptionist: 'studio',
      host: SERVER,
      runtime: 'node',
      answering: true,
      operator_address: `http://127.0.0.1:8752 on ${SERVER}`,
      service: { kind: 'systemd', enabled: true, active: true },
      secrets_to_enter: ['numbers.alpha:ACCOUNT_KEY', 'numbers.alpha:SIGNING_KEY'],
    });
    expect(output.lines.join('\n')).toContain(
      `ssh -t ${SERVER} .local/share/cardea/bin/cardea settings wizard studio numbers`,
    );

    // No secret crossed: not in any command, not in any input, not in the unpacked settings archive.
    expect(remote.host.everything()).not.toContain(HANDED);
    for (const call of remote.host.calls) {
      if (call.input === undefined || call.input[0] !== 0x1f) continue;
      expect(gunzipSync(call.input).toString('latin1')).not.toContain(HANDED);
    }
    const serverSecrets = readFileSync(join(remote.home, SECRETS_FILE), 'utf8');
    expect(serverSecrets).not.toContain(HANDED);
    expect(serverSecrets).toMatch(/^CARDEA_OPERATOR_TOKEN=/m);
    // The copy here is unchanged.
    expect((await h.rows()).map(({ slug, state }) => ({ slug, state }))).toEqual([{ slug: 'studio', state: 'ready' }]);
  });

  it('a server with Podman and no Node runs the container', async () => {
    const remote = fakeServer({ node: undefined, podman: true });
    const h = whereHome({ remote: remote.host });
    const id = await setUpForServer(h);
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    const { output } = approvedJson(approved.out);
    expect(output).toMatchObject({ runtime: 'podman', service: { kind: 'podman', enabled: true } });
    const scripts = remote.host.calls.map((call) => call.argv[2] ?? '');
    expect(scripts.some((s) => s.includes('podman build -t "$1" app.new'))).toBe(true);
    expect(scripts.some((s) => s.includes('podman run --rm --userns=keep-id'))).toBe(true);
    const quadlet = remote.host.files.get(UNIT_FILES.podman) ?? '';
    expect(quadlet).toContain('Volume=%h/.local/share/cardea/home:/data:Z');
    expect(quadlet).toContain('PublishPort=127.0.0.1:8752:8752');
    expect(await serverRows(remote.home)).toEqual([{ slug: 'studio', state: 'blocked' }]);
  });

  it('says clearly when the server has neither Node 24 nor Podman, and installs nothing', async () => {
    const remote = fakeServer({ node: { path: '/usr/bin/node', version: 'v20.11.0' } });
    const h = whereHome({ remote: remote.host });
    const id = await setUpForServer(h);
    const refused = await h.cli(['approve', id]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(
      `${SERVER} has neither Node 24.15 or newer with npm nor Podman (found Node 20.11.0). Install one of them there`,
    );
    expect(remote.host.calls).toHaveLength(1);
  });

  it('says clearly when the server cannot be reached over SSH', async () => {
    const unreachable = fakeHost({ where: SERVER });
    unreachable.run = async () => ({ code: 255, stdout: '', stderr: 'ssh: connect to host: Connection refused' });
    const h = whereHome({ remote: unreachable });
    const id = await setUpForServer(h);
    const refused = await h.cli(['approve', id]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`Could not reach ${SERVER} over SSH`);
    expect(refused.err).toContain('without a password prompt');
  });

  it('the SSH host is a host, never an option', async () => {
    const h = whereHome();
    await h.services.initInstance(h.home, request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(HANDED) }));
    for (const host of ['-oProxyCommand=touch x', 'a b', 'host;reboot', '']) {
      const refused = await h.cli(['where', 'move', 'studio', '--host', host]);
      expect(refused.code, host).toBe(1);
    }
    expect(h.remote.calls).toEqual([]);
  });
});

const TYPED: Record<string, string> = {
  ovhApplicationKey: KEYS[0],
  ovhApplicationSecret: KEYS[1],
  ovhConsumerKey: KEYS[2],
};

describe('PANT-3022 host rental', () => {
  it('quotes before spending, installs only on terminal approval and confirms release by email token', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh();
    let email = false;
    const commands: string[][] = [];
    const h = whereHome({
      askSecret: async (field) =>
        field.name === 'terminationToken'
          ? email
            ? Secret.of('sample-email')
            : undefined
          : Secret.of(TYPED[field.name] ?? ''),
      deps: {
        host: ovh.host,
        terminal: (program, args) => {
          commands.push([program, ...args]);
          return true;
        },
        installer: async () => new TextEncoder().encode(INSTALLER),
        ssh: (host) => {
          if (host !== `debian@${service}`) throw new Error('Wrong destination');
          return remote.host;
        },
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.ovh-us',
          'where.region': 'US-WEST-OR',
          'where.address': 'calls.example.org',
        },
        { [ACCOUNT_KEY]: Secret.of(HANDED) },
      ),
    );
    const notes = made.ok ? made.where?.join(' ') : made.reason;
    expect(notes).toContain('Rent OVH US VPS-2 in US-WEST-OR, month to month');
    expect(notes).toContain('USD 10.00 a month before tax. OVH tells the tax only at checkout');
    expect(notes).toContain('a certificate for calls.example.org');
    const id = notes?.match(/cardea approve (\S+)/)?.[1] ?? '';
    expect(id).not.toBe('');
    expect((await h.cli(['host', 'rent', 'studio', '--monthly-usd', '10.00', '--yes'])).code).not.toBe(0);
    expect((await h.cli(['host', 'rent', 'missing', '--monthly-usd', '10.00'])).code).not.toBe(0);
    expect(ovh.calls).toHaveLength(1);
    expect(commands).toHaveLength(0);
    expect(remote.host.calls).toHaveLength(0);
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    for (const key of KEYS) expect(approved.out).not.toContain(key);
    expect(ovh.calls).toContain('GET /me/payment/method?status=VALID');
    expect(commands[0]).toEqual(
      expect.arrayContaining(['ssh-copy-id', 'StrictHostKeyChecking=ask', `debian@${service}`]),
    );
    // install-server runs there, then the person approves the web name at the server's own terminal (D41).
    const installer = remote.host.calls.find((call) => call.argv.join(' ').includes('cat > install-server'));
    expect(Buffer.from(installer?.input ?? []).toString()).toBe(INSTALLER);
    expect(remote.host.calls.some((call) => call.argv.join(' ').includes('sudo -n bash install-server'))).toBe(true);
    expect(commands[1]).toEqual(
      expect.arrayContaining([
        'ssh',
        '-t',
        'StrictHostKeyChecking=yes',
        `debian@${service}`,
        "sudo cardea public-address set 'calls.example.org'",
      ]),
    );
    const output = approvedJson(approved.out).output;
    expect(output).toMatchObject({ order: 42, service, installed: true });
    expect(output.lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^3\/6 Running install-server/),
        '  Cardea 0.0.0-test is installed',
        "6/6 https://calls.example.org answers: callers' phone company can reach this server.",
      ]),
    );
    expect(remote.host.everything()).not.toContain(HANDED);
    expect((await serverRows(remote.home)).map((r) => r.slug)).toEqual(['studio']);
    expect((await h.cli(['approve', id])).code).not.toBe(0);
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
    expect((await h.cli(['host', 'inspect', service, '--json'])).out).toContain('running');
    expect((await h.cli(['host', 'release', service, '--yes'])).code).not.toBe(0);
    expect((await h.cli(['host', 'release', service, '--json'])).out).toContain('requested');
    expect(ovh.released()).toBe(false);
    email = true;
    expect((await h.cli(['host', 'release', service, '--json'])).out).toContain('confirmed');
    expect(ovh.released()).toBe(true);
  });
  it('a key or payment problem stops before the approval is used up, so the same approval rents once fixed (PANT-3392)', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh();
    ovh.noPayment();
    ovh.credential.rules = ovh.credential.rules.filter((rule) => rule.path !== '/me/*');
    const h = whereHome({
      askSecret: async (field) => (TYPED[field.name] ? Secret.of(TYPED[field.name] ?? '') : undefined),
      deps: {
        host: ovh.host,
        terminal: () => true,
        installer: async () => new TextEncoder().encode(INSTALLER),
        ssh: (host) => {
          if (host !== `debian@${service}`) throw new Error('Wrong destination');
          return remote.host;
        },
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.ovh-us',
          'where.region': 'US-WEST-OR',
          'where.address': 'calls.example.org',
        },
        { [ACCOUNT_KEY]: Secret.of(HANDED) },
      ),
    );
    const id = (made.ok ? (made.where ?? []).join(' ') : made.reason).match(/cardea approve (\S+)/)?.[1] ?? '';
    expect(id).not.toBe('');

    const noRights = await h.cli(['approve', id]);
    expect(noRights.code).not.toBe(0);
    expect(`${noRights.out}${noRights.err}`).toMatch(
      /lack rights Cardea needs: GET \/me\/payment\/method, GET \/me\/order\/\*\/details.*step 3/,
    );

    ovh.credential.rules.push({ method: 'GET', path: '/me/*' });
    const noPayment = await h.cli(['approve', id]);
    expect(noPayment.code).not.toBe(0);
    expect(`${noPayment.out}${noPayment.err}`).toMatch(/Nothing was ordered or changed\..*no payment method.*step 2/);
    expect(ovh.ordered()).toBe(false);

    ovh.pay();
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    expect(approvedJson(approved.out).output).toMatchObject({ order: 42, service });
    for (const key of KEYS) expect(approved.out).not.toContain(key);
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
  it('refuses both catalog drift and a changed checkout total', async () => {
    const ovh = fakeOvh(11);
    const offer = await ovh.host.quote('US-EAST-VA');
    const token = Secret.of('sample-access');
    await expect(ovh.host.rent({ ...offer, monthlyUsd: '9.00' }, token)).rejects.toThrow('Offer changed');
    await expect(ovh.host.rent(offer, token)).rejects.toThrow('Checkout total');
    expect(ovh.calls).not.toContain('POST /order/cart/cart/checkout');
  });
  it('orders with sales tax up to the approved total and refuses a higher one (PANT-3688)', async () => {
    const token = Secret.of('sample-access');
    const taxed = fakeOvh(10.8);
    const offer = await taxed.host.quote('US-EAST-VA');
    expect(offer).toEqual({ provider: OVH, plan: 'VPS-2', region: 'US-EAST-VA', monthlyUsd: '10.00' });
    const refused = await taxed.host.rent(offer, token).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(TotalAboveApproved);
    expect((refused as TotalAboveApproved).checkout).toEqual({
      monthlyUsd: '10.00',
      taxUsd: '0.80',
      totalUsd: '10.80',
    });
    expect(taxed.spent()).toBe(false);
    await expect(taxed.host.rent({ ...offer, taxUsd: '0.70', totalUsd: '10.70' }, token)).rejects.toThrow(
      TotalAboveApproved,
    );
    expect(taxed.spent()).toBe(false);
    await expect(taxed.host.rent({ ...offer, taxUsd: '0.80', totalUsd: '10.80' }, token)).resolves.toEqual({
      order: 42,
      service,
    });
    expect(taxed.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
  it('refuses a checkout that asks for a year in advance (PANT-3688)', async () => {
    const ovh = fakeOvh();
    ovh.yearly();
    const offer = await ovh.host.quote('US-WEST-OR');
    await expect(ovh.host.rent({ ...offer, totalUsd: '200.00' }, Secret.of('sample-access'))).rejects.toThrow(
      'Checkout price differs',
    );
    expect(ovh.spent()).toBe(false);
  });
  it('the rental approval refused for tax names the total, and the order goes through at it (PANT-3688)', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh(10.8);
    const h = whereHome({
      askSecret: async (field) => (TYPED[field.name] ? Secret.of(TYPED[field.name] ?? '') : undefined),
      deps: {
        host: ovh.host,
        terminal: () => true,
        installer: async () => new TextEncoder().encode(INSTALLER),
        ssh: () => remote.host,
      },
    });
    const made = await h.services.initInstance(
      h.home,
      request(
        {
          ...alphaAnswers('studio'),
          'where.skip': false,
          'where.place': 'rent-server',
          'where.provider': 'host.ovh-us',
          'where.region': 'US-WEST-OR',
          'where.address': 'calls.example.org',
        },
        { [ACCOUNT_KEY]: Secret.of(HANDED) },
      ),
    );
    const id = (made.ok ? (made.where ?? []).join(' ') : made.reason).match(/cardea approve (\S+)/)?.[1] ?? '';
    const refused = await h.cli(['approve', id]);
    expect(refused.code).not.toBe(0);
    const told = `${refused.out}${refused.err}`;
    expect(told).toContain(
      'Nothing was bought. OVH US asks USD 10.00 a month before tax and USD 0.80 tax: USD 10.80 a month in all',
    );
    expect(told).toContain('--monthly-usd 10.00 --tax-usd 0.80 --total-usd 10.80 --address calls.example.org');
    expect(ovh.spent()).toBe(false);
    expect(remote.host.calls).toHaveLength(0);

    const rent = ['host', 'rent', 'studio', '--region', 'US-WEST-OR', '--monthly-usd', '10.00'];
    const rented = await h.cli([
      ...rent,
      '--tax-usd',
      '0.80',
      '--total-usd',
      '10.80',
      '--address',
      'calls.example.org',
    ]);
    expect(rented.err).toBe('');
    expect(h.questions.join('\n')).toContain(
      'USD 10.00 a month before tax, USD 0.80 tax as OVH tells it: USD 10.80 a month in all.',
    );
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
  it('the first check says plainly when the address does not answer yet, and names the DNS record (PANT-3688)', async () => {
    const remote = fakeServer({ addressState: 'dns_missing' });
    const h = whereHome({ deps: { terminal: () => true, installer: async () => new TextEncoder().encode(INSTALLER) } });
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(HANDED) }),
    );
    expect(made).toMatchObject({ ok: true });
    const where = createWhereServicesFor(h, remote.host);
    const done = await where.installOnServer(h.home, {
      slug: 'studio' as Slug,
      host: SERVER,
      address: 'calls.example.org',
    });
    expect(done).toMatchObject({ answering: false, state: 'dns_missing' });
    expect(done.lines).toContain(
      `6/6 https://calls.example.org does not answer yet, so no call can arrive. Make the DNS record A calls.example.org → 192.0.2.10 where you bought the name, then run ssh -t ${SERVER} sudo cardea public-address check`,
    );
    expect((await serverRows(remote.home)).map((r) => r.slug)).toEqual(['studio']);
    expect(remote.host.everything()).not.toContain(HANDED);
  });
  it('an install that finds no published release says how to give one and install by hand (PANT-3688)', async () => {
    const remote = fakeServer({ installFails: 'found no published release at https://github.com/mdostal/cardea' });
    const h = whereHome();
    const made = await h.services.initInstance(
      h.home,
      request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(HANDED) }),
    );
    expect(made).toMatchObject({ ok: true });
    const where = createWhereServicesFor(h, remote.host);
    await expect(
      where.installOnServer(h.home, { slug: 'studio' as Slug, host: SERVER, address: 'calls.example.org' }),
    ).rejects.toThrow(/CARDEA_SERVER_RELEASE=<cardea-x\.y\.z\.tar\.gz>.*sudo bash install-server/);
    expect(remote.host.calls.some((call) => call.argv.join(' ').includes('where receive'))).toBe(false);
  });
});

/** The `where` services of `h` with the server at `remote`, a person who approves at its terminal and a test installer. */
function createWhereServicesFor(h: ReturnType<typeof whereHome>, remote: FakeHost) {
  return createWhereServices({
    local: h.local,
    ssh: () => remote,
    adapters: h.mechanism.registry,
    version: '0.0.0-test',
    terminal: () => true,
    installer: async () => new TextEncoder().encode(INSTALLER),
  });
}
