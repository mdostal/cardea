// The exact text of every unit file Cardea writes, pinned once (PANT-4968), and what the readers make of it.
// A unit holds paths and listener settings only; the last test checks that nothing else gets in.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOOR_PORT,
  DOOR_UNIT,
  DOOR_UNIT_FILE,
  doorUnit,
  doorUnitCli,
  doorUnitConfigFolder,
  doorUnitPort,
  FIRST_SERVICE_UNIT,
  homePath,
  isServiceFile,
  LISTEN_VARIABLES,
  listenEnv,
  literalPath,
  operatorPortIn,
  podmanQuadlet,
  portsIn,
  ServiceLayoutError,
  serviceUnitCli,
  systemdUnit,
  timerUnits,
  unitFilePath,
  unitHome,
  writtenByCardea,
  writtenHome,
} from '../../src/service-manager/index.js';

const HOME = '/data/example/home';
const NODE = '/usr/bin/node';
const CLI = '/opt/example/app/apps/receptionist/dist/cli/main.js';

describe('where unit files live', () => {
  it('below the user’s config folder, by kind', () => {
    expect(unitFilePath.service('cardea')).toBe('systemd/user/cardea.service');
    expect(unitFilePath.timer('cardea-update')).toBe('systemd/user/cardea-update.timer');
    expect(unitFilePath.container('cardea')).toBe('containers/systemd/cardea.container');
    expect(FIRST_SERVICE_UNIT).toBe('cardea.service');
    expect(DOOR_UNIT).toBe('one-cardea.service');
    expect(DOOR_UNIT_FILE).toBe('systemd/user/one-cardea.service');
    expect(isServiceFile('systemd/user/cardea.service')).toBe(true);
    expect(isServiceFile('systemd/user/cardea-update.timer')).toBe(false);
    expect(isServiceFile('containers/systemd/cardea.container')).toBe(false);
  });
});

describe('the service unit', () => {
  it('runs `cardea start` with Node, for the user, with no new privileges', () => {
    const unit = systemdUnit({ home: HOME, node: NODE, cli: CLI, env: { CARDEA_PORT: '8762' } });
    expect(unit).toBe(
      [
        '# Written by Cardea (cardea where service install). Holds no secret.',
        '[Unit]',
        'Description=Cardea receptionist service',
        'Wants=network-online.target',
        'After=network-online.target',
        '',
        '[Service]',
        'Type=simple',
        `Environment=CARDEA_HOME=${HOME}`,
        'Environment=CARDEA_PORT=8762',
        `ExecStart=${NODE} ${CLI} start`,
        'Restart=on-failure',
        'RestartSec=5',
        'UMask=0077',
        'NoNewPrivileges=yes',
        '',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    );
    expect(writtenByCardea(unit)).toBe(true);
    expect(unitHome(unit)).toBe(HOME);
    expect(writtenHome(unit)).toBe(HOME);
    expect(serviceUnitCli(unit)).toBe(CLI);
    expect(operatorPortIn(unit)).toBe(8762);
    expect(portsIn(unit)).toEqual([8762]);
    expect(() => systemdUnit({ home: HOME })).toThrow(ServiceLayoutError);
  });

  it('a Podman container is read-only, drops every capability and publishes on loopback only', () => {
    const quadlet = podmanQuadlet({
      home: HOME,
      image: 'localhost/cardea:1.0.0',
      port: 8762,
      container: 'cardea-annex',
      env: { CARDEA_PUBLIC_PORT: '8763' },
    });
    expect(quadlet).toBe(
      [
        '# Written by Cardea (cardea where service install). Holds no secret.',
        '[Unit]',
        'Description=Cardea receptionist service (Podman)',
        'Wants=network-online.target',
        'After=network-online.target',
        '',
        '[Container]',
        'Image=localhost/cardea:1.0.0',
        'ContainerName=cardea-annex',
        `Volume=${HOME}:/data:Z`,
        'UserNS=keep-id:uid=10001,gid=10001',
        'ReadOnly=true',
        'Tmpfs=/tmp',
        'DropCapability=ALL',
        'NoNewPrivileges=true',
        'PublishPort=127.0.0.1:8762:8752',
        'PublishPort=127.0.0.1:8763:8763',
        'Environment=CARDEA_PUBLIC_PORT=8763',
        'Environment=CARDEA_PUBLIC_HOST=0.0.0.0',
        '',
        '[Service]',
        'Restart=on-failure',
        'RestartSec=5',
        '',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    );
    expect(unitHome(quadlet)).toBe(HOME);
    expect(operatorPortIn(quadlet)).toBe(8762);
    expect(portsIn(quadlet)).toEqual([8762, 8763, 8763]);
    const plain = podmanQuadlet({ home: HOME, image: 'localhost/cardea:1.0.0' });
    expect(plain).toContain('ContainerName=cardea\n');
    expect(plain).toContain('PublishPort=127.0.0.1:8752:8752\n');
    expect(plain.match(/^PublishPort=/gm)).toHaveLength(1);
    expect(() => podmanQuadlet({ home: HOME })).toThrow(ServiceLayoutError);
  });

  it('a unit carries listener settings and nothing else from the environment', () => {
    const kept = listenEnv({
      CARDEA_PORT: '8762',
      CARDEA_HOST: '127.0.0.1',
      CARDEA_OPERATOR_TOKEN: 'not-a-setting',
      GEMINI_API_KEY: 'not-a-setting',
      CARDEA_PUBLIC_HOST: 'has a space',
      CARDEA_VOICE_LINK_PORT: '',
    });
    expect(kept).toEqual({ CARDEA_HOST: '127.0.0.1', CARDEA_PORT: '8762' });
    expect(Object.keys(kept).every((name) => (LISTEN_VARIABLES as readonly string[]).includes(name))).toBe(true);
    const unit = systemdUnit({ home: HOME, node: NODE, cli: CLI, env: { GEMINI_API_KEY: 'not-a-setting' } });
    expect(unit).not.toContain('not-a-setting');
    expect(unit).not.toMatch(/TOKEN|KEY|SECRET|PASSWORD/);
  });

  it('a path is absolute or below the user’s home, and never one a unit could misread', () => {
    expect(literalPath('/data/100%/home')).toBe('/data/100%%/home');
    expect(homePath('.local/share/cardea/home')).toBe('%h/.local/share/cardea/home');
    for (const bad of ['relative/path', '/has space', '/has"quote', '/has$dollar', '/has\\slash']) {
      expect(() => literalPath(bad)).toThrow(ServiceLayoutError);
    }
    for (const bad of ['/absolute', 'has space', 'has%percent']) {
      expect(() => homePath(bad)).toThrow(ServiceLayoutError);
    }
    expect(unitHome(systemdUnit({ home: literalPath('/data/100%/home'), node: NODE, cli: CLI }))).toBe(
      '/data/100%/home',
    );
  });
});

describe('the shared page’s unit', () => {
  it('runs `cardea door serve` on a loopback port', () => {
    const unit = doorUnit({ node: NODE, cli: CLI, port: 8744, configFolder: '/data/example/config' });
    expect(unit).toBe(
      [
        '# Written by Cardea (cardea door start). Holds no secret.',
        '[Unit]',
        'Description=Cardea: one page for all companies',
        'Wants=network-online.target',
        'After=network-online.target',
        '',
        '[Service]',
        'Type=simple',
        'Environment=XDG_CONFIG_HOME=/data/example/config',
        'Environment=CARDEA_DOOR_PORT=8744',
        `ExecStart=${NODE} ${CLI} door serve`,
        'Restart=on-failure',
        'RestartSec=5',
        'UMask=0077',
        'NoNewPrivileges=yes',
        '',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    );
    expect(doorUnitCli(unit)).toBe(CLI);
    expect(doorUnitPort(unit)).toBe(8744);
    expect(doorUnitConfigFolder(unit)).toBe('/data/example/config');
    const plain = doorUnit({ node: NODE, cli: CLI, port: DEFAULT_DOOR_PORT });
    expect(plain).not.toContain('XDG_CONFIG_HOME');
    expect(doorUnitConfigFolder(plain)).toBeUndefined();
    expect(doorUnitPort('')).toBe(DEFAULT_DOOR_PORT);
    // Not a company's unit: it names no home.
    expect(unitHome(unit)).toBeUndefined();
  });
});

describe('the update check and its timer', () => {
  const HEAL = 'if [ ! -d app ]; then mv app.old app; fi';

  it('checks once an hour, and puts the program folder back first when the paths are plain', () => {
    const units = timerUnits(HOME, NODE, CLI, '/opt/example', HEAL);
    expect(units.service).toBe(
      [
        '# Written by Cardea (cardea update mode). Holds no secret.',
        '[Unit]',
        'Description=Cardea update check',
        '',
        '[Service]',
        'Type=oneshot',
        `Environment=CARDEA_HOME=${HOME}`,
        `ExecStart=/bin/sh -c 'cd /opt/example && { ${HEAL}; }; exec ${NODE} ${CLI} update auto'`,
        'UMask=0077',
        '',
      ].join('\n'),
    );
    expect(units.timer).toBe(
      [
        '# Written by Cardea (cardea update mode).',
        '[Unit]',
        'Description=Cardea update check, hourly',
        '',
        '[Timer]',
        'OnCalendar=hourly',
        'RandomizedDelaySec=15min',
        'Persistent=true',
        '',
        '[Install]',
        'WantedBy=timers.target',
        '',
      ].join('\n'),
    );
  });

  it('runs the check alone when there is no program folder to heal, or a path is not plain', () => {
    const plain = `ExecStart=${NODE} ${CLI} update auto\n`;
    expect(timerUnits(HOME, NODE, CLI, undefined, HEAL).service).toContain(plain);
    expect(timerUnits(HOME, NODE, CLI, '/opt/has space', HEAL).service).toContain(plain);
    expect(timerUnits(HOME, NODE, CLI, "/opt/it's", HEAL).service).not.toContain('/bin/sh');
  });
});
