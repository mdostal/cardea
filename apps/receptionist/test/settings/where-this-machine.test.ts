// S11.08 (s11-where-it-runs): "this machine" and "start at boot" write a user service, and `cardea
// status` shows it enabled. The service manager is a fake host: no unit reaches this machine's own.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import {
  LAUNCH_AGENT_LABEL,
  launchAgentPath,
  lingerNote,
  macAgent,
  serviceUnitCli,
  systemdUnit,
  userService,
} from '../../src/service-manager/index.js';
import { SERVICE_UNIT, UNIT_FILES } from '../../src/where/service.js';
import { fakeHost } from '../support/fake-host.js';
import { asLine, toServiceManager } from '../support/service-words.js';
import { plainAnswers, request } from '../wizard/setup-support.js';
import { CLI, NODE, whereHome } from './where-harness.js';

const UNIT = UNIT_FILES.systemd;
const QUADLET = UNIT_FILES.podman;

describe('S11.08 this machine, started at boot', () => {
  it('writes a user unit and cardea status shows it enabled', async () => {
    const h = whereHome();
    const made = await h.services.initInstance(
      h.home,
      request({ ...plainAnswers('studio'), 'where.place': 'this-machine', 'where.start_at_boot': true }),
    );
    expect(made).toMatchObject({ ok: true });
    if (!made.ok) return;
    expect(made.where).toEqual([`where: Wrote ${UNIT} on this machine and started cardea.service (systemd).`]);

    // The unit runs this home with this Node and CLI, and carries no secret, only the home.
    const unit = h.local.files.get(UNIT) ?? '';
    expect(unit).toContain(`Environment=CARDEA_HOME=${h.home}`);
    expect(serviceUnitCli(unit)).toBe(CLI);
    expect(unit).toBe(systemdUnit({ home: h.home, node: NODE, cli: CLI }));
    expect(unit).not.toMatch(/TOKEN|KEY|SECRET|PASSWORD/);
    expect(h.local.calls.map((call) => call.argv.join(' '))).toEqual(
      expect.arrayContaining(
        [userService.reload(), userService.enable(SERVICE_UNIT), userService.restart(SERVICE_UNIT)].map(asLine),
      ),
    );

    // `cardea status` (status.get) shows it.
    const status = await h.cli(['status', '--json']);
    expect(status.err).toBe('');
    expect(JSON.parse(status.out)).toMatchObject({
      receptionists: [{ slug: 'studio', state: 'ready' }],
      service: { kind: 'systemd', installed: true, enabled: true, active: true, starts_at_boot: true },
    });
    const text = await h.cli(['status']);
    expect(text.out).toMatch(/service: .*"enabled":true/);
    const shown = JSON.parse((await h.cli(['where', 'show', '--json'])).out) as { service: { file: string } };
    expect(shown.service).toMatchObject({ enabled: true });
    // It prints where this home's service file is, so no document has to guess the path.
    expect(isAbsolute(shown.service.file)).toBe(true);
    expect(shown.service.file.endsWith(join('systemd', 'user', 'cardea.service'))).toBe(true);
  });

  it('on macOS where show names the start-at-login entry and the full path of its file, and elsewhere says nothing of it (PANT-4975)', async () => {
    const account = mkdtempSync(join(tmpdir(), 'cardea-account-'));
    try {
      const made = async (deps: Parameters<typeof whereHome>[0]) => {
        const h = whereHome(deps);
        expect(await h.services.initInstance(h.home, request(plainAnswers('studio')))).toMatchObject({ ok: true });
        return h;
      };
      const mac = await made({ deps: { platform: 'darwin', userHome: account } });
      const before = JSON.parse((await mac.cli(['where', 'show', '--json'])).out) as {
        login_entry: { name: string; file: string; present: boolean; stop: string };
      };
      // The path is built by the module that asks the entry to restart Cardea, the same one `cardea stop` and an update use.
      expect(before.login_entry).toEqual({
        name: LAUNCH_AGENT_LABEL,
        file: launchAgentPath(account),
        present: false,
        stop: macAgent.stopByHand(),
      });
      expect(before.login_entry.file.startsWith(account)).toBe(true);
      mkdirSync(dirname(before.login_entry.file), { recursive: true });
      writeFileSync(before.login_entry.file, '<plist/>');
      const after = JSON.parse((await mac.cli(['where', 'show', '--json'])).out) as {
        login_entry: { present: boolean };
      };
      expect(after.login_entry.present).toBe(true);
      // An entry installed with nobody at the screen is in the background session, and the stop command says so.
      writeFileSync(before.login_entry.file, '<plist><string>Background</string></plist>');
      const background = JSON.parse((await mac.cli(['where', 'show', '--json'])).out) as {
        login_entry: { stop: string };
        next?: string;
      };
      expect(before.login_entry.stop).toContain(' gui/');
      expect(background.login_entry.stop).toBe(before.login_entry.stop.replace(' gui/', ' user/'));
      // On a Mac that entry does the job, so no Linux service is suggested.
      expect(background.next).toBeUndefined();
      // Cardea only reads the file.
      expect(readFileSync(before.login_entry.file, 'utf8')).toContain('Background');

      const linux = await made({ deps: { platform: 'linux', userHome: account } });
      expect(JSON.parse((await linux.cli(['where', 'show', '--json'])).out)).not.toHaveProperty('login_entry');
      expect(JSON.parse((await (await made({})).cli(['where', 'show', '--json'])).out)).not.toHaveProperty(
        'login_entry',
      );
    } finally {
      rmSync(account, { recursive: true, force: true });
    }
  });

  it('this machine stays the default: Enter installs nothing and status shows no service', async () => {
    const h = whereHome();
    const made = await h.services.initInstance(h.home, request(plainAnswers('studio')));
    expect(made).toMatchObject({ ok: true });
    expect(made).not.toHaveProperty('where');
    expect(h.local.files.size).toBe(0);
    const asked = asLine(userService.isEnabled(SERVICE_UNIT));
    expect(h.local.calls.filter((call) => toServiceManager(call.argv) && asLine(call.argv) !== asked)).toEqual([]);
    const status = JSON.parse((await h.cli(['status', '--json'])).out);
    expect(status).not.toHaveProperty('service');
  });

  it('podman: a Quadlet container from the image, the home at /data, published on loopback only', async () => {
    const h = whereHome({ local: fakeHost({ podman: true }) });
    const made = await h.services.initInstance(
      h.home,
      request({
        ...plainAnswers('studio'),
        'where.start_at_boot': true,
        'where.service': 'podman',
      }),
    );
    expect(made).toMatchObject({ ok: true });
    expect(h.local.calls.map((call) => call.argv.join(' '))).toContain(
      'podman build -t localhost/cardea:0.0.0-test -f /opt/cardea/Dockerfile /opt/cardea',
    );
    const quadlet = h.local.files.get(QUADLET) ?? '';
    expect(quadlet).toContain('Image=localhost/cardea:0.0.0-test');
    expect(quadlet).toContain(`Volume=${h.home}:/data:Z`);
    expect(quadlet).toContain('PublishPort=127.0.0.1:8752:8752');
    expect(quadlet).toContain('ReadOnly=true');
    expect(quadlet).toContain('DropCapability=ALL');
    const status = JSON.parse((await h.cli(['status', '--json'])).out);
    expect(status.service).toMatchObject({ kind: 'podman', enabled: true, active: true });
  });

  it('says how to start at boot when the user services wait for a login', async () => {
    const lingering = whereHome({ local: fakeHost({ linger: false }) });
    const made = await lingering.services.initInstance(
      lingering.home,
      request({ ...plainAnswers('studio'), 'where.start_at_boot': true }),
    );
    expect(made.ok && made.where?.join('\n')).toContain(lingerNote(lingering.local.where));
    expect(JSON.parse((await lingering.cli(['status', '--json'])).out).service).toMatchObject({
      enabled: true,
      starts_at_boot: false,
    });
  });

  it('says clearly when this machine has no systemd user manager, and keeps the receptionist', async () => {
    const bare = whereHome({ local: fakeHost({ systemd: false }) });
    const kept = await bare.services.initInstance(
      bare.home,
      request({ ...plainAnswers('studio'), 'where.start_at_boot': true }),
    );
    expect(kept).toMatchObject({ ok: true });
    const note = kept.ok ? (kept.where ?? []).join('\n') : '';
    expect(note).toContain('has no systemd user manager');
    expect(note).toContain('cardea where service install --kind systemd');
    expect(bare.local.files.size).toBe(0);
  });

  it('a remote client gets the command; only a person at the terminal installs a service', async () => {
    const h = whereHome();
    const made = await h.services.initInstance(h.home, {
      ...request({ ...plainAnswers('studio'), 'where.start_at_boot': true }),
      by: { actor: 'operator', via: 'api' },
    });
    expect(made.ok && made.where).toEqual([
      'where: a person installs the service at the terminal: cardea where service install --kind systemd',
    ]);
    expect(h.local.files.size).toBe(0);
  });

  it('where.service.install and where.service.remove, and the refused path', async () => {
    const h = whereHome();
    await h.services.initInstance(h.home, request(plainAnswers('studio')));
    const ctx = createOperationContext({ home: h.home, via: 'cli', services: h.services });
    await expect(operations.invoke(ctx, 'where.service.install', {})).resolves.toMatchObject({
      service: { kind: 'systemd', enabled: true },
      next: 'cardea status',
    });
    const removed = await h.cli(['where', 'service', 'remove', '--yes']);
    expect(removed.err).toBe('');
    expect(removed.out).toContain('removed: true');
    expect(h.local.files.size).toBe(0);
  });

  it('refuses a path a unit file cannot hold, naming why', async () => {
    const homeWithSpace = whereHome({ deps: { node: '/opt/my node/bin/node' } });
    await homeWithSpace.services.initInstance(homeWithSpace.home, request(plainAnswers('studio')));
    const refused = await homeWithSpace.cli(['where', 'service', 'install']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('a space, a quote');
  });
});
