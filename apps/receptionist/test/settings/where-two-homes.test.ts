// PANT-3662 (s29-more-homes): two Cardea homes on one machine, each with its own service, port, update
// timer and restart. The service manager is a fake host shared by both homes: nothing reaches this
// machine's own service manager, and the operator's own install is never touched.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveListenConfig, withDefaultPublicListener } from '../../src/core/listen-config.js';
import { unitFilePath, userService, userServiceLine } from '../../src/service-manager/index.js';
import { createUpdateServices, serviceCommands } from '../../src/update/services.js';
import type { HostResult } from '../../src/where/host.js';
import { selfRestart, unitOfCgroup } from '../../src/where/self-restart.js';
import { DEFAULT_SERVICE_NAMES, homeTag, resolveServiceNames, serviceNames } from '../../src/where/service.js';
import { createWholeInstall } from '../../src/where/whole-install.js';
import { type FakeHost, fakeHost } from '../support/fake-host.js';
import { asLine, isUnitCommand } from '../support/service-words.js';
import { plainAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

const FIRST = DEFAULT_SERVICE_NAMES.files.systemd;
const FIRST_TIMER = DEFAULT_SERVICE_NAMES.timerFiles;
const PERSON = { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' } as const;

/** Two homes set up on one machine, each started at boot; the first one first. */
async function twoHomes(local: FakeHost = fakeHost({ tar: true }), kind?: 'podman') {
  const answers = (slug: string) =>
    request({
      ...plainAnswers(slug),
      'where.place': 'this-machine',
      'where.start_at_boot': true,
      ...(kind === undefined ? {} : { 'where.service': kind }),
    });
  const first = whereHome({ local });
  const firstMade = await first.services.initInstance(first.home, answers('studio'));
  const second = whereHome({ local, folder: 'annex' });
  const secondMade = await second.services.initInstance(second.home, answers('annex'));
  const name = `cardea-${homeTag(second.home)}`;
  return { local, first, second, firstMade, secondMade, name };
}

const ran = (host: FakeHost) => host.calls.map((call) => call.argv.join(' '));

describe('PANT-3662 two Cardeas on one computer', () => {
  it('a second home gets its own service and ports, and the first keeps running', async () => {
    const { local, first, second, secondMade, name } = await twoHomes();
    const firstUnit = local.files.get(FIRST) ?? '';
    expect(firstUnit).toContain(`Environment=CARDEA_HOME=${first.home}`);
    // The first home's unit carries no port: it keeps the defaults it always had.
    expect(firstUnit).not.toContain('CARDEA_PORT');

    const own = unitFilePath.service(name);
    expect(secondMade).toMatchObject({
      ok: true,
      where: [`where: Wrote ${own} on this machine and started ${name}.service (systemd).`],
    });
    const unit = local.files.get(own) ?? '';
    expect(unit).toContain(`Environment=CARDEA_HOME=${second.home}`);
    expect(unit).toContain('Environment=CARDEA_PORT=8762');
    expect(unit).toContain('Environment=CARDEA_PUBLIC_DEFAULT_PORT=8763');
    expect(unit).toContain('Environment=CARDEA_VOICE_PORT_BASE=30000');
    // The first home's file is as it was, and its service is still enabled and running.
    expect(local.files.get(FIRST)).toBe(firstUnit);
    expect(local.active).toEqual(new Set(['cardea.service', `${name}.service`]));
    expect(local.enabled).toEqual(new Set(['cardea.service', `${name}.service`]));

    // Each home's status shows its own service.
    const status = JSON.parse((await second.cli(['status', '--json'])).out);
    expect(status.service).toMatchObject({ kind: 'systemd', installed: true, active: true });

    // The ports the second home's service starts on never meet the first home's.
    const env = Object.fromEntries(
      [...unit.matchAll(/^Environment=(CARDEA_[A-Z_]+)=(\S+)$/gm)].map((m) => [m[1], m[2]] as const),
    );
    const listen = withDefaultPublicListener(resolveListenConfig(env), env);
    expect(listen.operator.port).toBe(8762);
    expect(listen.public?.port).toBe(8763);
    expect(withDefaultPublicListener(resolveListenConfig({}), {}).public?.port).toBe(8753);
  });

  it('a third home takes the next free ports', async () => {
    const { local } = await twoHomes();
    const third = whereHome({ local, folder: 'branch' });
    await third.services.initInstance(
      third.home,
      request({ ...plainAnswers('branch'), 'where.place': 'this-machine', 'where.start_at_boot': true }),
    );
    const unit = local.files.get(unitFilePath.service(`cardea-${homeTag(third.home)}`)) ?? '';
    expect(unit).toContain('Environment=CARDEA_PORT=8772');
    expect(unit).toContain('Environment=CARDEA_PUBLIC_DEFAULT_PORT=8773');
    expect(unit).toContain('Environment=CARDEA_VOICE_PORT_BASE=30300');
  });

  it('a home beside this one passes over ports another program listens on (PANT-4116)', async () => {
    // 8762 is held by something else, and so is the port after 8772; once written, the ports stay.
    const local = fakeHost({ tar: true });
    const busy = new Set([8762, 8773]);
    const portFree = async (port: number) => !busy.has(port);
    const first = whereHome({ local, deps: { portFree } });
    const startsAtBoot = (slug: string) =>
      request({ ...plainAnswers(slug), 'where.place': 'this-machine', 'where.start_at_boot': true });
    await first.services.initInstance(first.home, startsAtBoot('studio'));
    const second = whereHome({ local, folder: 'annex', deps: { portFree } });
    await second.services.initInstance(second.home, startsAtBoot('annex'));
    const own = unitFilePath.service(`cardea-${homeTag(second.home)}`);
    const unit = local.files.get(own) ?? '';
    expect(unit).toContain('Environment=CARDEA_PORT=8782');
    expect(unit).toContain('Environment=CARDEA_PUBLIC_DEFAULT_PORT=8783');
    expect(unit).toContain('Environment=CARDEA_VOICE_PORT_BASE=30600');

    // Its own service now holds the ports: installing it again keeps them.
    busy.add(8782).add(8783);
    await second.services.where?.installService(second.home, 'systemd');
    expect(local.files.get(own)).toBe(unit);
  });

  it('podman: each home has its own container name and published port', async () => {
    const { local, second, name } = await twoHomes(fakeHost({ podman: true }), 'podman');
    const firstQuadlet = local.files.get(DEFAULT_SERVICE_NAMES.files.podman) ?? '';
    expect(firstQuadlet).toContain('ContainerName=cardea');
    expect(firstQuadlet).toContain('PublishPort=127.0.0.1:8752:8752');
    const quadlet = local.files.get(unitFilePath.container(name)) ?? '';
    expect(quadlet).toContain(`ContainerName=${name}`);
    expect(quadlet).toContain(`Volume=${second.home}:/data:Z`);
    expect(quadlet).toContain('PublishPort=127.0.0.1:8762:8752');
  });

  it('an install made before keeps its service names when it is installed again or updated', async () => {
    // One home, as every install was before several homes.
    const local = fakeHost({ tar: true });
    const only = whereHome({ local });
    await only.services.initInstance(
      only.home,
      request({ ...plainAnswers('studio'), 'where.place': 'this-machine', 'where.start_at_boot': true }),
    );
    const before = local.files.get(FIRST);
    expect((await only.cli(['where', 'service', 'install'])).code).toBe(0);
    expect([...local.files.keys()]).toEqual([FIRST]);
    expect(local.files.get(FIRST)).toBe(before);

    const names = await resolveServiceNames(local, only.home);
    expect(names.unit).toBe('cardea.service');
    expect(names.timer).toBe('cardea-update.timer');
    expect(serviceCommands(names)).toMatchObject({
      stop: userServiceLine.stop('cardea.service'),
      start: userServiceLine.start('cardea.service'),
    });
    const update = updates(local);
    await update.setMode(only.home, 'notify', PERSON);
    expect([...local.files.keys()].sort()).toEqual([FIRST, FIRST_TIMER.service, FIRST_TIMER.timer].sort());
    expect(local.enabled.has('cardea-update.timer')).toBe(true);
  });

  it('a unit file that names no home is still the first home’s', async () => {
    const local = fakeHost();
    local.files.set(FIRST, '[Service]\nExecStart=/usr/bin/true\n');
    expect((await resolveServiceNames(local, '/data/cardea-home')).unit).toBe('cardea.service');
  });

  it('an update or a restart of one home never touches the other', async () => {
    const { local, first, second, name } = await twoHomes();
    const update = updates(local);
    await update.setMode(first.home, 'notify', PERSON);
    await update.setMode(second.home, 'notify', PERSON);
    expect(local.files.get(FIRST_TIMER.service)).toContain(`CARDEA_HOME=${first.home}`);
    expect(local.files.get(serviceNames(name).timerFiles.service)).toContain(`CARDEA_HOME=${second.home}`);
    expect(local.enabled.has('cardea-update.timer')).toBe(true);
    expect(local.enabled.has(`${name}-update.timer`)).toBe(true);

    // The update of each home stops and starts its own service.
    expect(serviceCommands(await resolveServiceNames(local, second.home))).toMatchObject({
      stop: userServiceLine.stop(`${name}.service`),
      start: userServiceLine.start(`${name}.service`),
    });
    expect(serviceCommands(await resolveServiceNames(local, first.home)).stop).toBe(
      userServiceLine.stop('cardea.service'),
    );

    // `cardea where answer` restarts only the second home's service.
    local.calls.length = 0;
    const whole = createWholeInstall({
      local,
      running: () => false,
      repoint: async () => ({ connected: 0, refused: 0 }),
    });
    const answered = await whole.answer(second.home, PERSON);
    expect(answered.restarted).toBe(true);
    const restarts = ran(local).filter((line) => isUnitCommand(line, 'restart', 'stop', 'start'));
    expect(restarts).toEqual([asLine(userService.restart(`${name}.service`))]);
    expect(local.active.has('cardea.service')).toBe(true);
  });

  it('the running service restarts its own unit, found in its control group', async () => {
    const name = 'cardea-annex-0a1b2c3d';
    const cgroup = `0::/user.slice/user-1000.slice/app.slice/${name}.service\n`;
    expect(unitOfCgroup(cgroup)).toBe(`${name}.service`);
    expect(unitOfCgroup('0::/user.slice/user-1000.slice/session-2.scope\n')).toBeUndefined();
    expect(unitOfCgroup('0::/user.slice/app.slice/cardea-update.service\n')).toBeUndefined();

    const calls: string[] = [];
    const shell = {
      where: 'this machine',
      async run(argv: readonly string[]): Promise<HostResult> {
        calls.push(argv.join(' '));
        if (argv[0] === 'cat') return { code: 0, stdout: cgroup, stderr: '' };
        if (argv.includes('--property=MainPID')) {
          return { code: 0, stdout: argv.at(-1) === `${name}.service` ? '4711\n' : '99\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    expect(await selfRestart(shell, 4711).restart()).toBe(true);
    expect(calls.at(-1)).toBe(asLine(userService.restartSoon(`${name}.service`)));
    expect(calls.some((line) => / cardea\.service$/.test(line))).toBe(false);
    // A process that is not its unit's main process restarts nothing.
    calls.length = 0;
    expect(await selfRestart(shell, 12).restart()).toBe(false);
    expect(calls.some((line) => line.includes('restart'))).toBe(false);
  });

  it('removing the second home removes only its own service and timer', async () => {
    const { local, first, second, name } = await twoHomes();
    const update = updates(local);
    await update.setMode(first.home, 'notify', PERSON);
    await update.setMode(second.home, 'notify', PERSON);

    const removed = await second.cli(['where', 'service', 'remove', '--yes']);
    expect(removed.code).toBe(0);
    expect(removed.out).toContain(`${name}.service`);
    await update.setMode(second.home, 'off', PERSON);

    expect([...local.files.keys()].sort()).toEqual([FIRST, FIRST_TIMER.service, FIRST_TIMER.timer].sort());
    expect(local.active.has('cardea.service')).toBe(true);
    expect(local.enabled).toEqual(new Set(['cardea.service', 'cardea-update.timer']));
    const touched = ran(local).filter((line) => isUnitCommand(line, 'disableNow', 'stop'));
    expect(touched.every((line) => line.includes(name))).toBe(true);
    // The first home is not moved to new names by the second one leaving.
    expect((await resolveServiceNames(local, first.home)).unit).toBe('cardea.service');
  });
});

/** The update services over the shared fake machine, as an install laid out by scripts/install. */
function updates(local: FakeHost) {
  const base = mkdtempSync(join(tmpdir(), 'cardea-two-homes-'));
  return createUpdateServices({
    version: '1.0.0',
    local,
    root: join(base, 'app'),
    inContainer: false,
    node: '/opt/node24/bin/node',
    cli: '/opt/cardea/app/apps/receptionist/dist/cli/main.js',
    liveCalls: async () => 0,
  });
}
