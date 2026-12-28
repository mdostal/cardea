import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defaultHome, resolveHome } from '../../src/home/resolve.js';
import { systemdUnit } from '../../src/where/service.js';
import { testHomeRoot } from '../support/test-home.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const scratch = () => mkdtempSync(join(tmpdir(), 'resolve-'));

describe('resolveHome', () => {
  it('prefers the --home flag over CARDEA_HOME and XDG', () => {
    const flag = scratch();
    expect(resolveHome({ flag, env: { CARDEA_HOME: scratch(), XDG_DATA_HOME: scratch() } })).toBe(flag);
  });

  it('uses CARDEA_HOME when there is no flag', () => {
    const home = scratch();
    expect(resolveHome({ env: { CARDEA_HOME: home, XDG_DATA_HOME: scratch(), CARDEA_TEST: '1' } })).toBe(home);
  });

  it('resolves a relative flag against the working directory', () => {
    const base = scratch();
    const target = join(base, 'b');
    expect(resolveHome({ flag: relative(process.cwd(), target), env: {} })).toBe(target);
    expect(resolveHome({ flag: join(base, 'a', '..', 'b'), env: {} })).toBe(target);
  });

  it('falls back to cardea under XDG_DATA_HOME, then under $HOME/.local/share', () => {
    const xdg = scratch();
    expect(resolveHome({ env: { XDG_DATA_HOME: xdg } })).toBe(join(xdg, 'cardea'));
    const home = scratch();
    expect(resolveHome({ env: { HOME: home } })).toBe(join(home, '.local', 'share', 'cardea'));
    expect(resolveHome({ env: { HOME: home, XDG_DATA_HOME: 'relative/data' } })).toBe(
      join(home, '.local', 'share', 'cardea'),
    );
  });

  describe('on Windows (platform injected)', () => {
    const platform = 'win32' as const;

    it('is Cardea under %LOCALAPPDATA%', () => {
      const env = { LOCALAPPDATA: 'C:\\Users\\pat\\AppData\\Local', USERPROFILE: 'C:\\Users\\other' };
      expect(defaultHome({ env, platform, path: win32 })).toBe('C:\\Users\\pat\\AppData\\Local\\Cardea');
    });

    it('falls back to AppData\\Local under %USERPROFILE% when %LOCALAPPDATA% is missing or relative', () => {
      const profile = 'C:\\Users\\pat';
      const want = 'C:\\Users\\pat\\AppData\\Local\\Cardea';
      expect(defaultHome({ env: { USERPROFILE: profile }, platform, path: win32 })).toBe(want);
      expect(defaultHome({ env: { LOCALAPPDATA: 'AppData', USERPROFILE: profile }, platform, path: win32 })).toBe(want);
    });

    it('ignores the XDG directories and HOME', () => {
      const env = { LOCALAPPDATA: 'D:\\Local', XDG_DATA_HOME: '/data', HOME: '/home/pat' };
      expect(defaultHome({ env, platform, path: win32 })).toBe('D:\\Local\\Cardea');
    });

    it('resolves to it, and never reads a systemd unit', () => {
      const local = scratch();
      const user = scratch();
      const dir = join(user, '.config', 'systemd', 'user');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'cardea.service'),
        systemdUnit({ home: scratch(), node: '/opt/node', cli: '/opt/main.js' }),
      );
      expect(resolveHome({ env: { LOCALAPPDATA: local, HOME: user }, platform })).toBe(join(local, 'Cardea'));
    });

    it('still lets --home and CARDEA_HOME win, and refuses the default under CARDEA_TEST', () => {
      const local = scratch();
      const other = scratch();
      expect(resolveHome({ flag: other, env: { LOCALAPPDATA: local }, platform })).toBe(other);
      expect(resolveHome({ env: { LOCALAPPDATA: local, CARDEA_HOME: other }, platform })).toBe(other);
      expect(() => resolveHome({ env: { LOCALAPPDATA: local, CARDEA_TEST: '1' }, platform })).toThrow(/CARDEA_TEST=1/);
    });
  });

  it('is unchanged on Linux and macOS: %LOCALAPPDATA% is ignored', () => {
    const xdg = scratch();
    for (const platform of ['linux', 'darwin'] as const) {
      expect(resolveHome({ env: { XDG_DATA_HOME: xdg, LOCALAPPDATA: scratch() }, platform })).toBe(join(xdg, 'cardea'));
      expect(defaultHome({ env: { HOME: '/home/pat', LOCALAPPDATA: 'C:\\L' }, platform })).toBe(
        join('/home/pat', '.local', 'share', 'cardea'),
      );
    }
  });

  describe('with the user service of `cardea where service install`', () => {
    const withUnit = (text: string) => {
      const user = scratch();
      const dir = join(user, '.config', 'systemd', 'user');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'cardea.service'), text);
      return user;
    };
    const unit = (home: string) => systemdUnit({ home, node: '/opt/node', cli: '/opt/main.js' });

    it('uses the home the service runs on, before the default', () => {
      const home = scratch();
      expect(resolveHome({ env: { HOME: withUnit(unit(home)) } })).toBe(home);
      const user = withUnit(unit('%h/desk%%1'));
      expect(resolveHome({ env: { HOME: user } })).toBe(join(user, 'desk%1'));
    });

    it('still lets --home and CARDEA_HOME win, and refuses to guess under CARDEA_TEST', () => {
      const user = withUnit(unit(scratch()));
      const other = scratch();
      expect(resolveHome({ flag: other, env: { HOME: user } })).toBe(other);
      expect(resolveHome({ env: { HOME: user, CARDEA_HOME: other } })).toBe(other);
      expect(() => resolveHome({ env: { HOME: user, CARDEA_TEST: '1' } })).toThrow(/CARDEA_TEST=1/);
    });

    it('ignores a unit Cardea did not write', () => {
      const user = withUnit(`[Service]\nEnvironment=CARDEA_HOME=${scratch()}\n`);
      expect(resolveHome({ env: { HOME: user } })).toBe(join(user, '.local', 'share', 'cardea'));
    });
  });

  it('XDG default is refused under CARDEA_TEST', () => {
    const xdg = scratch();
    expect(() => resolveHome({ env: { CARDEA_TEST: '1', XDG_DATA_HOME: xdg } })).toThrow(/CARDEA_TEST=1.*CARDEA_HOME/s);
    expect(() => resolveHome({ flag: '', env: { CARDEA_TEST: '1', CARDEA_HOME: '' } })).toThrow(/CARDEA_TEST=1/);
    // The vitest setup sets CARDEA_HOME under TMPDIR before any test starts, so code under test resolves it.
    const home = testHomeRoot();
    expect(home.startsWith(tmpdir())).toBe(true);
    expect(resolveHome({ env: process.env })).toBe(home);
  });

  it('refuses a home inside this checkout', () => {
    expect(() => resolveHome({ flag: join(repoRoot, 'cardea-home'), env: {} })).toThrow(/git work tree/);
  });
});
