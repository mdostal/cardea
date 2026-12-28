// s29-org-menu (PANT-3663, D140): the list of the Cardeas on this computer is one file of the user account, kept in no
// install, and holds a name and a local address per install and nothing else.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  INSTALLS_FILE,
  installName,
  installsFolder,
  localAddress,
  MAX_INSTALLS,
  NO_INSTALLS,
  openInstallsList,
} from '../../src/home/installs-list.js';
import type { HomePath } from '../../src/home/resolve.js';
import { testHomeRoot } from '../support/test-home.js';

const scratch = () => {
  const root = testHomeRoot();
  const home = join(root, 'instance') as HomePath;
  const config = join(root, 'account-config');
  return { home, config, env: { XDG_CONFIG_HOME: config } };
};

it('lives in the account config folder, never in a test default or inside the install', () => {
  const { home, config } = scratch();
  expect(installsFolder({ XDG_CONFIG_HOME: config })).toBe(join(config, 'cardea'));
  // A test never reaches the real one: without a scratch XDG_CONFIG_HOME there is no list at all.
  expect(installsFolder({ HOME: join(testHomeRoot(), 'account-home') })).toBeUndefined();
  expect(installsFolder({ XDG_CONFIG_HOME: 'relative/path' })).toBeUndefined();
  expect(openInstallsList({}, home)).toBe(NO_INSTALLS);
  expect(openInstallsList({ XDG_CONFIG_HOME: join(home, 'inside') }, home)).toBe(NO_INSTALLS);
  expect(openInstallsList({ XDG_CONFIG_HOME: home }, home)).toBe(NO_INSTALLS);
});

it('keeps a name and a local address per install, keyed on the address, in a private file', () => {
  const { home, config, env } = scratch();
  const list = openInstallsList(env, home);
  expect(list.read()).toEqual([]);
  list.remember({ name: 'Example Studio', address: localAddress(8752) });
  list.remember({ name: 'Example Annex', address: localAddress(8762) });
  list.remember({ name: 'Example Studio Two', address: localAddress(8752) });
  expect(list.read()).toEqual([
    { name: 'Example Studio Two', address: 'http://127.0.0.1:8752/' },
    { name: 'Example Annex', address: 'http://127.0.0.1:8762/' },
  ]);
  const path = join(config, 'cardea', INSTALLS_FILE);
  expect(statSync(path).mode & 0o077).toBe(0);
  expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')).installs[0]).sort()).toEqual(['address', 'name']);
  expect(existsSync(join(home, INSTALLS_FILE))).toBe(false);
});

it('takes only local addresses and one-line names, and reads a damaged file as empty', () => {
  const { home, config, env } = scratch();
  const list = openInstallsList(env, home);
  expect(() => list.remember({ name: 'Remote', address: 'https://cardea.example.test/' })).toThrow();
  expect(() => list.remember({ name: 'Path', address: 'http://127.0.0.1:8752/ui/start' })).toThrow();
  expect(() => list.remember({ name: '', address: localAddress(8752) })).toThrow();
  expect(installName('  Example\n\u0007Studio   ')).toBe('Example Studio');
  expect(installName('\n\t ')).toBeUndefined();
  expect(installName('x'.repeat(80))).toHaveLength(60);

  mkdirSync(join(config, 'cardea'), { recursive: true });
  writeFileSync(
    join(config, 'cardea', INSTALLS_FILE),
    '{"installs":[{"name":"A","address":"http://127.0.0.1:1/","home":"/x"}]}',
  );
  expect(list.read()).toEqual([]);
  writeFileSync(join(config, 'cardea', INSTALLS_FILE), 'not json');
  expect(list.read()).toEqual([]);
});

it('keeps the newest entries when there are too many', () => {
  const { home, env } = scratch();
  const list = openInstallsList(env, home);
  for (let n = 0; n < MAX_INSTALLS + 3; n++) list.remember({ name: `Org ${n}`, address: localAddress(9000 + n) });
  const kept = list.read();
  expect(kept).toHaveLength(MAX_INSTALLS);
  expect(kept[0]?.name).toBe('Org 3');
});

it('PANT-3702 forgets one entry by its address and nothing else', () => {
  const { home, env } = scratch();
  const list = openInstallsList(env, home);
  list.remember({ name: 'Example Studio', address: localAddress(8752) });
  list.remember({ name: 'Example Garden', address: localAddress(8762) });
  expect(list.forget(localAddress(8762))).toBe(true);
  expect(list.read()).toEqual([{ name: 'Example Studio', address: localAddress(8752) }]);
  expect(list.forget(localAddress(8762))).toBe(false);
  expect(list.forget('http://example.com/')).toBe(false);
  expect(list.read()).toHaveLength(1);
  // It adds itself again when it starts.
  list.remember({ name: 'Example Garden', address: localAddress(8762) });
  expect(list.read()).toHaveLength(2);
  expect(NO_INSTALLS.forget(localAddress(8762))).toBe(false);
});
