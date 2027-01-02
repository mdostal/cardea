// S11.09 (s11-where-it-runs): "your own server" with a reachable SSH host. Nothing moves until a person
// approves at the terminal; then Cardea is installed and started there, the settings arrive, no secret
// crosses in clear, and the operator listener's address is printed. The server is a fake SSH host whose
// disk is a folder in the test's scratch space; `cardea where receive` runs there for real.
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
import { signedMessage } from '../../src/update/verify.js';
import { MoveError } from '../../src/where/move.js';
import type { PublishedRelease } from '../../src/where/release-files.js';
import { SERVICE_UNIT, UNIT_FILES } from '../../src/where/service.js';
import { createWhereServices, type WhereDeps } from '../../src/where/services.js';
import { type FakeHost, fakeHost } from '../support/fake-host.js';
import { fakeOvh, KEYS, service } from '../support/fake-ovh.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';
import { fakeServer, SERVER, whereHome } from './where-harness.js';

/** What the test hands over as the server installer. */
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
  it('a server installer that cannot be had stops before anything is ordered, and the same approval rents once it can (PANT-4975)', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh();
    const commands: string[][] = [];
    let installer: (() => Promise<Uint8Array>) | undefined;
    const h = whereHome({
      askSecret: async (field) => (TYPED[field.name] ? Secret.of(TYPED[field.name] ?? '') : undefined),
      deps: {
        host: ovh.host,
        terminal: (program, args) => {
          commands.push([program, ...args]);
          return true;
        },
        // No test installer at first: the real look runs, in a program folder that names none and with no network.
        installer: () =>
          installer?.() ??
          Promise.reject(new MoveError('install-server is not the one this release names. It was not used.')),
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

    const refused = await h.cli(['approve', id]);
    expect(refused.code).not.toBe(0);
    expect(`${refused.out}${refused.err}`).toMatch(
      /Nothing was ordered\. install-server is not the one this release names/,
    );
    expect(ovh.ordered()).toBe(false);
    expect(commands).toEqual([]);
    expect(remote.host.calls).toEqual([]);

    installer = async () => new TextEncoder().encode(INSTALLER);
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    expect(approvedJson(approved.out).output).toMatchObject({ order: 42, service, installed: true });
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
  it('a server that would install an older Cardea, or none, is not ordered, and is once the release is out (PANT-4975)', async () => {
    const remote = fakeServer();
    const ovh = fakeOvh();
    const commands: string[][] = [];
    // What the releases page has as its newest, as a new server would find it.
    let published: () => Promise<PublishedRelease | undefined> = async () => ({ version: '0.1.0', archive: true });
    const h = whereHome({
      askSecret: async (field) => (TYPED[field.name] ? Secret.of(TYPED[field.name] ?? '') : undefined),
      deps: {
        host: ovh.host,
        terminal: (program, args) => {
          commands.push([program, ...args]);
          return true;
        },
        installer: async () => new TextEncoder().encode(INSTALLER),
        version: '0.1.3',
        published: () => published(),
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
    const refusal = async () => {
      const run = await h.cli(['approve', id]);
      expect(run.code).not.toBe(0);
      return `${run.out}${run.err}`;
    };

    expect(await refusal()).toMatch(
      /Nothing was ordered\. A new server would install Cardea 0\.1\.0, the newest published release, and this is Cardea 0\.1\.3\. An older Cardea may not be able to take over this install\..*CARDEA_SERVER_RELEASE=/,
    );
    // The release page exists with its installers, and the signed archive is not there yet.
    published = async () => ({ version: '0.1.3', archive: false });
    expect(await refusal()).toMatch(
      /Nothing was ordered\. The newest published release, Cardea 0\.1\.3, has no signed archive yet/,
    );
    published = async () => ({ version: '0.1.3-dev.4', archive: true });
    expect(await refusal()).toMatch(/would install Cardea 0\.1\.3-dev\.4, the newest published release/);
    published = async () => undefined;
    expect(await refusal()).toMatch(/Nothing was ordered\. A new server would find no published release of Cardea/);
    published = async () => {
      throw new Error('the releases page could not be reached');
    };
    expect(await refusal()).toMatch(
      /Nothing was ordered\. Cardea could not see which release a new server would install \(the releases page could not be reached\)/,
    );
    expect(ovh.ordered()).toBe(false);
    expect(commands).toEqual([]);
    expect(remote.host.calls).toEqual([]);

    // The very release this Cardea is, with its archive: the same approval rents.
    published = async () => ({ version: '0.1.3', archive: true });
    const approved = await h.cli(['approve', id, '--json']);
    expect(approved.err).toBe('');
    expect(approvedJson(approved.out).output).toMatchObject({ order: 42, service, installed: true });
    expect(ovh.calls.filter((c) => c === 'POST /order/cart/cart/checkout')).toHaveLength(1);
  });
  it('a handed-over archive that is older than this Cardea, or not signed with a release key, is refused before the order (PANT-4975)', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cardea-handed-'));
    try {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const other = generateKeyPairSync('ed25519');
      const put = (version: string, key: KeyObject) => {
        const archive = join(folder, `cardea-${version}.tar.gz`);
        const bytes = new TextEncoder().encode(`archive of ${version} (test)`);
        writeFileSync(archive, bytes);
        writeFileSync(`${archive}.sig`, sign(null, signedMessage(version, bytes), key));
        return archive;
      };
      const kit = (release: string, version = '0.1.3') =>
        createWhereServices({
          local: fakeHost({ tar: true }),
          env: { CARDEA_SERVER_RELEASE: release },
          version,
          root: folder,
          installer: async () => new TextEncoder().encode(INSTALLER),
          trustedKeys: () => [publicKey],
          published: async () => {
            throw new Error('not asked when an archive is handed over');
          },
        }).serverInstallKit(folder as HomePath);

      await expect(kit(put('0.1.0', privateKey))).rejects.toThrow(
        /cardea-0\.1\.0\.tar\.gz is Cardea 0\.1\.0, and this is Cardea 0\.1\.3\. An older Cardea may not be able to take over/,
      );
      await expect(kit(put('0.1.3', other.privateKey))).rejects.toThrow(
        /cannot be installed on a server: release 0\.1\.3 is not signed by a trusted key\. The server installer takes only a release signed with a Cardea release key/,
      );
      // A signature made for another version does not carry over to a renamed file.
      const renamed = put('0.1.4', privateKey);
      writeFileSync(`${renamed}.sig`, readFileSync(`${put('0.1.3', privateKey)}.sig`));
      await expect(kit(renamed)).rejects.toThrow(/release 0\.1\.4 is not signed by a trusted key/);
      await expect(kit(put('0.1.3', privateKey))).resolves.toMatchObject({ installer: expect.any(Uint8Array) });
      await expect(kit(put('0.2.0', privateKey))).resolves.toMatchObject({ installer: expect.any(Uint8Array) });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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
  // D263: the installers are release files of their own. The install of a rented server takes the server installer
  // from the folder of the release archive, from a local update feed or from the release page, and uses it only
  // when it is the file this release names. All of it is settled before the first login.
  describe('the installers of a release', () => {
    const SERVER_INSTALLER = '#!/usr/bin/env bash\n# install-server of the release (test)\n';
    const PROGRAM_INSTALLER = '#!/usr/bin/env bash\n# install of the release (test)\n';
    const hex = (text: string) => createHash('sha256').update(text).digest('hex');
    const sent = (remote: ReturnType<typeof fakeServer>, file: string) => {
      const call = remote.host.calls.find((c) => c.argv.join(' ').endsWith(`cat > ${file}`));
      return call === undefined ? undefined : Buffer.from(call.input ?? []).toString();
    };

    /** A program folder that names the two installers, and a folder that holds files under their names. */
    function release(files: { server?: string; program?: string }) {
      const root = mkdtempSync(join(tmpdir(), 'cardea-program-'));
      writeFileSync(
        join(root, 'release-files.sha256'),
        `${hex(PROGRAM_INSTALLER)}  install\n${hex(SERVER_INSTALLER)}  install-server\n`,
      );
      const folder = mkdtempSync(join(tmpdir(), 'cardea-feed-'));
      if (files.server !== undefined) writeFileSync(join(folder, 'install-server'), files.server);
      if (files.program !== undefined) writeFileSync(join(folder, 'install'), files.program);
      return { root, folder };
    }

    async function homeWith(deps: Partial<WhereDeps>, remote: ReturnType<typeof fakeServer>, env = {}) {
      const h = whereHome();
      const made = await h.services.initInstance(
        h.home,
        request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(HANDED) }),
      );
      expect(made).toMatchObject({ ok: true });
      const where = createWhereServices({
        local: h.local,
        ssh: () => remote.host,
        adapters: h.mechanism.registry,
        version: '9.9.9',
        terminal: () => true,
        env,
        fetchImpl: (async () => {
          throw new Error('nothing may be downloaded in this test');
        }) as unknown as typeof fetch,
        ...deps,
      });
      return { h, where };
    }
    const move = { slug: 'studio' as Slug, host: SERVER, address: 'calls.example.org' };

    it('installs a server with the server installer of a local update feed, when it is the named file', async () => {
      const remote = fakeServer();
      const files = release({ server: SERVER_INSTALLER });
      const { h, where } = await homeWith({ root: files.root, releaseFolder: async () => files.folder }, remote);
      const done = await where.installOnServer(h.home, move);
      expect(done.lines[1]).toBe(`2/6 Copying the server installer to ${SERVER}.`);
      expect(sent(remote, 'install-server')).toBe(SERVER_INSTALLER);
      // No release archive was handed over, so the server fetches its own release and its installer.
      expect(sent(remote, 'install')).toBeUndefined();
      expect((await serverRows(remote.home)).map((r) => r.slug)).toEqual(['studio']);
    });

    it('hands over a release archive with its signature and its install file, all from one folder', async () => {
      const remote = fakeServer();
      const files = release({ server: SERVER_INSTALLER, program: PROGRAM_INSTALLER });
      const archive = join(files.folder, 'cardea-9.9.9.tar.gz');
      writeFileSync(archive, 'the archive');
      writeFileSync(`${archive}.sig`, 'its signature');
      const { h, where } = await homeWith({ root: files.root }, remote, { CARDEA_SERVER_RELEASE: archive });
      await where.installOnServer(h.home, move);
      expect(sent(remote, 'install-server')).toBe(SERVER_INSTALLER);
      expect(sent(remote, 'install')).toBe(PROGRAM_INSTALLER);
      const ran = remote.host.calls.find((call) => call.argv.join(' ').includes('sudo -n bash install-server'));
      expect(ran?.argv.slice(-2)).toEqual(['--from', 'cardea-9.9.9.tar.gz']);
    });

    it('takes the named file from the release page when the feed already holds the next release (its file differs)', async () => {
      const remote = fakeServer();
      const files = release({ server: `${SERVER_INSTALLER}# of the next release\n` });
      const asked: string[] = [];
      const { h, where } = await homeWith(
        {
          root: files.root,
          releaseFolder: async () => files.folder,
          fetchImpl: (async (input: string | URL | Request) => {
            asked.push(String(input instanceof Request ? input.url : input));
            return new Response(SERVER_INSTALLER);
          }) as typeof fetch,
        },
        remote,
      );
      await where.installOnServer(h.home, move);
      expect(asked).toEqual(['https://github.com/mdostal/cardea/releases/download/v9.9.9/install-server']);
      expect(sent(remote, 'install-server')).toBe(SERVER_INSTALLER);
    });

    it('beside an archive of another release, the install file goes along for the server installer to check', async () => {
      const remote = fakeServer();
      const files = release({ server: SERVER_INSTALLER, program: 'the install of 9.9.10\n' });
      const archive = join(files.folder, 'cardea-9.9.10.tar.gz');
      writeFileSync(archive, 'the archive');
      writeFileSync(`${archive}.sig`, 'its signature');
      const { h, where } = await homeWith({ root: files.root }, remote, { CARDEA_SERVER_RELEASE: archive });
      await where.installOnServer(h.home, move);
      // The server installer is this program's own, checked here; the archive's `install` is checked on the server
      // against the list inside the signed archive, which this program does not hold.
      expect(sent(remote, 'install-server')).toBe(SERVER_INSTALLER);
      expect(sent(remote, 'install')).toBe('the install of 9.9.10\n');
    });

    it('an archive without its signature stops before the first login', async () => {
      const remote = fakeServer();
      const files = release({ server: SERVER_INSTALLER });
      const archive = join(files.folder, 'cardea-9.9.9.tar.gz');
      writeFileSync(archive, 'the archive');
      const logins: string[] = [];
      const { h, where } = await homeWith(
        { root: files.root, terminal: (program) => logins.push(program) > 0 },
        remote,
        { CARDEA_SERVER_RELEASE: archive },
      );
      await expect(where.installOnServer(h.home, move)).rejects.toThrow(/needs its \.sig beside it/);
      expect(logins).toEqual([]);
      expect(remote.host.calls).toEqual([]);
    });

    it('refuses an installer that is not the one this release names, and copies nothing to the server', async () => {
      for (const files of [
        release({ server: `${SERVER_INSTALLER}echo changed\n` }),
        release({ server: SERVER_INSTALLER, program: 'another install\n' }),
      ]) {
        const remote = fakeServer();
        const archive = join(files.folder, 'cardea-9.9.9.tar.gz');
        writeFileSync(archive, 'the archive');
        writeFileSync(`${archive}.sig`, 'its signature');
        const { h, where } = await homeWith({ root: files.root }, remote, { CARDEA_SERVER_RELEASE: archive });
        await expect(where.installOnServer(h.home, move)).rejects.toThrow(
          /is not the install(-server)? of Cardea 9\.9\.9: its SHA-256 differs from the one this release names\. It was not used\./,
        );
        // Refused before the first login: nothing at all reached the server.
        expect(remote.host.calls).toEqual([]);
      }
    });

    it('downloads the server installer of the running version when no folder has it, and checks it the same', async () => {
      const files = release({});
      const asked: string[] = [];
      const serve = (body: string) =>
        (async (input: string | URL | Request) => {
          asked.push(String(input instanceof Request ? input.url : input));
          return new Response(body);
        }) as typeof fetch;
      const good = fakeServer();
      const first = await homeWith({ root: files.root, fetchImpl: serve(SERVER_INSTALLER) }, good);
      await first.where.installOnServer(first.h.home, move);
      expect(asked).toEqual(['https://github.com/mdostal/cardea/releases/download/v9.9.9/install-server']);
      expect(sent(good, 'install-server')).toBe(SERVER_INSTALLER);

      const bad = fakeServer();
      const second = await homeWith({ root: files.root, fetchImpl: serve('not the installer\n') }, bad);
      await expect(second.where.installOnServer(second.h.home, move)).rejects.toThrow(/It was not used\./);
      expect(sent(bad, 'install-server')).toBeUndefined();
    });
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
