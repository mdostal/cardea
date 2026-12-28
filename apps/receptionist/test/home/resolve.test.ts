import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveHome } from '../../src/home/resolve.js';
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
