// The Raspberry Pi kit (PANT-4139): how its first start reads the device file, what it refuses, and that nothing
// secret gets into the result file. The whole first start is tried by hand in an emulated device
// (docs/raspberry-pi.md); these run the script's own steps on a folder that stands in for the boot partition.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
