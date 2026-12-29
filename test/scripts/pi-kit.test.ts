// The Raspberry Pi kit (PANT-4139): how its first start reads the device file, what it refuses, and that nothing
// secret gets into the result file. The whole first start is tried by hand in an emulated device
// (docs/raspberry-pi.md); these run the script's own steps on a folder that stands in for the boot partition.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const script = join(root, 'packaging/pi/first-boot');
const TAILSCALE_KEY = ['tskey', 'auth', 'not-a-real-one'].join('-');
let boot: string;
let publicKey: string;

beforeEach(() => {
  boot = mkdtempSync(join(tmpdir(), 'cardea-pi-kit-'));
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', join(boot, 'key')]);
  publicKey = readFileSync(join(boot, 'key.pub'), 'utf8').trim();
});
afterEach(() => rmSync(boot, { recursive: true, force: true }));

const step = (name: string) =>
  spawnSync('bash', [script, 'step', name], { encoding: 'utf8', env: { ...process.env, CARDEA_KIT_BOOT: boot } });
const device = (settings: Record<string, string>, name = 'cardea-device.conf', end = '\n') =>
  writeFileSync(
    join(boot, name),
    Object.entries({ HOST_NAME: 'front-desk', USER_NAME: 'keeper', SSH_KEY: publicKey, TAILSCALE_KEY, ...settings })
      .map(([key, value]) => `${key}=${value}${end}`)
      .join(''),
  );

describe.skipIf(process.platform !== 'linux')('the device file of the Raspberry Pi kit', () => {
  it('is taken as an editor on Windows writes it', () => {
    device({}, 'cardea-device.conf.txt', '\r\n');
    writeFileSync(
      join(boot, 'cardea-device.conf.txt'),
      `\ufeff${readFileSync(join(boot, 'cardea-device.conf.txt'), 'utf8')}`,
    );
    expect(step('device_file')).toMatchObject({ status: 0, stderr: '' });
  });

  it('is asked for in plain words when it is not there', () => {
    const { status, stderr } = step('device_file');
    expect(status).not.toBe(0);
    expect(stderr).toContain('there is no cardea-device.conf on the card');
  });

  it.each([
    [{ HOST_NAME: 'front desk' }, 'HOST_NAME'],
    [{ HOST_NAME: '$(reboot)' }, 'HOST_NAME'],
    [{ USER_NAME: 'Keeper;id' }, 'USER_NAME'],
    [{ USER_NAME: 'root' }, 'USER_NAME'],
    [{ USER_NAME: 'cardea' }, 'USER_NAME'],
    [{ SSH_KEY: '' }, 'SSH_KEY is missing'],
    [{ SSH_KEY: 'ssh-ed25519 AAAA...' }, 'not a public key'],
  ])('is refused with %o', (wrong, words) => {
    device(wrong as Record<string, string>);
    const { status, stderr } = step('device_file');
    expect(status).not.toBe(0);
    expect(stderr).toContain(words);
    expect(stderr).not.toContain(TAILSCALE_KEY);
  });

  it('never runs what is in it', () => {
    device({ TIME_ZONE: `$(touch ${join(boot, 'ran')})`, HOST_NAME: `\`touch ${join(boot, 'ran')}\`` });
    step('device_file');
    expect(() => readFileSync(join(boot, 'ran'))).toThrow();
  });

  describe('a device with a Cardea', () => {
    const program = '.local/share/cardea-app/app/apps/receptionist/dist/cli';
    const cardea = (home: string) =>
      spawnSync('bash', [script, 'step', 'cardea'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          CARDEA_KIT_BOOT: boot,
          CARDEA_KIT_DATA: home,
          CARDEA_KIT_STATE: join(boot, 'state'),
          CARDEA_KIT_LOG: join(boot, 'log'),
        },
      });
    const log = () => readFileSync(join(boot, 'log'), 'utf8');
    const installer = (body: string) => {
      mkdirSync(join(boot, 'cardea-kit'));
      writeFileSync(join(boot, 'cardea-kit/install-server'), body);
    };

    it('leaves one alone that was put there another way, by its data or by its program', () => {
      installer('echo installer ran\n');
      const data = join(boot, 'data');
      mkdirSync(join(data, 'front-desk'), { recursive: true });
      writeFileSync(join(data, 'front-desk/instance.db'), '');
      const served = join(boot, 'served');
      mkdirSync(join(served, program), { recursive: true });
      writeFileSync(join(served, program, 'main.js'), '');
      for (const home of [data, served]) expect(cardea(home)).toMatchObject({ status: 0, stderr: '' });
      expect(log().match(/it was left alone/g)).toHaveLength(2);
      expect(log()).not.toContain('installer ran');
    });

    it('goes on after a power cut in the middle, and never replaces the one it finished', () => {
      const home = join(boot, 'home');
      mkdirSync(join(home, program), { recursive: true });
      mkdirSync(join(boot, 'state'));
      // The power went after the program was in place and before the installer was through.
      writeFileSync(join(home, program, 'main.js'), '');
      writeFileSync(join(boot, 'state/cardea-begun'), '');
      installer('echo cardea-server: not yet; exit 1\n');
      expect(cardea(home)).toMatchObject({ status: 1, stderr: 'not yet\n' });
      writeFileSync(join(boot, 'cardea-kit/install-server'), 'echo installer ran\n');
      expect(cardea(home).status).toBe(0);
      expect(cardea(home).status).toBe(0);
      expect(log().match(/installer ran/g)).toHaveLength(1);
    });
  });

  it('says on the card what keeps the device from joining, and goes on by itself', () => {
    device({ TAILSCALE_SERVER: 'https://join.example.com:443' });
    const at = (name: string) => join(boot, name);
    for (const dir of ['bin', 'net/eth0']) mkdirSync(at(dir), { recursive: true });
    writeFileSync(at('net/eth0/carrier'), '0\n');
    const fake = (name: string, body: string) =>
      writeFileSync(at(`bin/${name}`), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    fake('ip', `[ ! -e ${at('route')} ] || echo 'default via 192.0.2.1'`);
    fake('getent', `[ "$2" = join.example.com ] && [ -e ${at('names')} ]`);
    fake('timedatectl', `[ -e ${at('clock')} ] && echo yes || echo no`);
    // Each wait keeps what the card says and mends the next thing.
    fake(
      'sleep',
      `grep 'network and clock' ${at('cardea-result.txt')} >> ${at('said')}
       if ! grep -q 1 ${at('net/eth0/carrier')}; then echo 1 > ${at('net/eth0/carrier')}
       elif [ ! -e ${at('route')} ]; then touch ${at('route')}
       elif [ ! -e ${at('names')} ]; then touch ${at('names')}
       else touch ${at('clock')}; fi`,
    );
    const done = spawnSync('bash', [script, 'step', 'network'], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${at('bin')}:${process.env.PATH}`,
        CARDEA_KIT_BOOT: boot,
        CARDEA_KIT_STATE: at('state'),
        CARDEA_KIT_STEPS: at('steps'),
        CARDEA_KIT_NET: at('net'),
      },
    });
    expect(done).toMatchObject({ status: 0, stderr: '' });
    const said = readFileSync(at('said'), 'utf8').trim().split(/\r?\n/);
    expect(said).toHaveLength(4);
    expect(said[0]).toContain('no network link: check the network cable');
    expect(said[1]).toContain('the router gave no address');
    expect(said[2]).toContain('join.example.com cannot be found');
    expect(said[3]).toContain('waiting for the right time');
  });

  it('refuses a kit with a damaged file', () => {
    mkdirSync(join(boot, 'cardea-kit'));
    writeFileSync(join(boot, 'cardea-kit/part'), 'whole');
    const sums = execFileSync('sha256sum', ['part'], { cwd: join(boot, 'cardea-kit'), encoding: 'utf8' });
    writeFileSync(join(boot, 'cardea-kit/SHA256SUMS'), sums);
    expect(step('kit').status).toBe(0);
    writeFileSync(join(boot, 'cardea-kit/part'), 'half');
    expect(step('kit')).toMatchObject({ status: 1, stderr: expect.stringContaining('copy it again') });
  });
});

describe('what the kit is made of', () => {
  it('names every package with a checksum, over https', () => {
    const lines = readFileSync(join(root, 'packaging/pi/packages.txt'), 'utf8').split('\n');
    const packages = lines.filter((line) => line && !line.startsWith('#'));
    expect(packages.length).toBeGreaterThan(5);
    for (const line of packages) expect(line).toMatch(/^[0-9a-f]{64} https:\/\/\S+\.deb$/);
  });

  it('starts from the boot partition with no user, no password and no command but its own', () => {
    const data = readFileSync(join(root, 'packaging/pi/user-data'), 'utf8');
    expect(data.startsWith('#cloud-config\n')).toBe(true);
    expect(data).toContain('users: []');
    expect(data).toContain('ssh_pwauth: false');
    expect(data.match(/^ {2}- /gm)).toHaveLength(1);
  });

  it('gives an example that is refused until it is filled in', () => {
    writeFileSync(
      join(boot, 'cardea-device.conf'),
      readFileSync(join(root, 'packaging/pi/cardea-device.conf.example'), 'utf8'),
    );
    if (process.platform === 'linux') expect(step('device_file').stderr).toContain('not a public key');
  });
});

describe('the command that prepares a card', () => {
  let kit: string;
  let card: string;
  beforeEach(() => {
    kit = join(boot, 'kit');
    card = join(boot, 'bootfs');
    mkdirSync(join(kit, 'cardea-kit'), { recursive: true });
    mkdirSync(card);
    writeFileSync(join(kit, 'user-data'), '#cloud-config\n');
    writeFileSync(join(kit, 'cardea-kit/VERSION'), '1.0.0\n');
    const sum = createHash('sha256').update('1.0.0\n').digest('hex');
    writeFileSync(join(kit, 'cardea-kit/SHA256SUMS'), `${sum}  VERSION\n`);
    for (const file of ['config.txt', 'cmdline.txt', 'meta-data', 'user-data']) writeFileSync(join(card, file), '#\n');
    writeFileSync(join(boot, 'tailscale'), `${TAILSCALE_KEY}\n`);
  });
  const make = (...more: string[]) =>
    spawnSync(
      'bash',
      [
        join(root, 'scripts/pi-card'),
        ...['--kit', kit, '--boot', card, '--name', 'front-desk', '--user', 'keeper'],
        ...['--ssh-key', join(boot, 'key.pub'), '--tailscale-key', join(boot, 'tailscale'), ...more],
      ],
      { encoding: 'utf8' },
    );

  it('copies the kit and writes a device file the first start takes, without showing the key', () => {
    const { status, stdout, stderr } = make('--time-zone', 'Europe/Berlin');
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(stdout).not.toContain(TAILSCALE_KEY);
    expect(readFileSync(join(card, 'user-data'), 'utf8')).toBe('#cloud-config\n');
    expect(readFileSync(join(card, 'cardea-device.conf'), 'utf8')).toContain(`TAILSCALE_KEY=${TAILSCALE_KEY}\n`);
    if (process.platform !== 'linux') return;
    const read = spawnSync('bash', [script, 'step', 'device_file'], {
      encoding: 'utf8',
      env: { ...process.env, CARDEA_KIT_BOOT: card },
    });
    expect(read).toMatchObject({ status: 0, stderr: '' });
  });

  it('writes nothing to a folder that is not the card', () => {
    rmSync(join(card, 'cmdline.txt'));
    expect(make()).toMatchObject({ status: 1, stderr: expect.stringContaining('is not the small partition') });
    expect(existsSync(join(card, 'cardea-kit'))).toBe(false);
  });

  it('refuses a private key', () => {
    expect(make('--ssh-key', join(boot, 'key'))).toMatchObject({
      status: 1,
      stderr: expect.stringContaining('is a private key'),
    });
    expect(existsSync(join(card, 'cardea-device.conf'))).toBe(false);
  });

  it('says so when the card reads back differently', () => {
    writeFileSync(join(kit, 'cardea-kit/VERSION'), '1.0.1\n');
    expect(make()).toMatchObject({ status: 1, stderr: expect.stringContaining('differs from the kit') });
  });
});
