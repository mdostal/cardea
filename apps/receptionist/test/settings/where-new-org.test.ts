// s29-org-menu (PANT-3663, D140): "Add an organisation" makes a new home beside this one, with a service and ports of
// its own, and nothing of this install: no receptionist, no token, no listener setting. The service manager is a fake
// host: nothing reaches this machine's systemd.
import { readdirSync, readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { isInitialised, prepareInstance } from '../../src/core/init.js';
import { localAddress, openInstallsList } from '../../src/home/installs-list.js';
import type { HomePath } from '../../src/home/resolve.js';
import { secretsPath } from '../../src/home/token.js';
import { unitFilePath } from '../../src/service-manager/index.js';
import { addOrganisation, folderSlug, newHomeFolder } from '../../src/where/new-home.js';
import { type PortFree, probePort } from '../../src/where/port-free.js';
import { homeTag } from '../../src/where/service.js';
import { fakeHost } from '../support/fake-host.js';
import { plainAnswers, request } from '../wizard/setup-support.js';
import { whereHome } from './where-harness.js';

const listOf = (home: HomePath) => openInstallsList({ XDG_CONFIG_HOME: join(dirname(home), 'account-config') }, home);

async function firstHome(service: boolean, portFree?: PortFree) {
  const local = fakeHost({ tar: true });
  // This process listens on its own settings; a new home must take none of them.
  const first = whereHome({
    local,
    deps: {
      env: { CARDEA_PUBLIC_HOST: '0.0.0.0', CARDEA_VOICE_LINK_PORT: '41000' },
      ...(portFree ? { portFree } : {}),
    },
  });
  const made = await first.services.initInstance(
    first.home,
    request({ ...plainAnswers('studio'), 'where.place': 'this-machine', 'where.start_at_boot': service }),
  );
  expect(made.ok).toBe(true);
  return { local, first, list: listOf(first.home) };
}

it('makes an empty home beside this one, with its own service and ports, and lists it', async () => {
  const { local, first, list } = await firstHome(true);
  const where = first.services.where;
  if (where === undefined) throw new Error('no where services');
  const answered: string[] = [];
  const added = await addOrganisation('Example New Org', {
    home: first.home,
    ownPort: 8752,
    list,
    where,
    prepare: prepareInstance,
    answers: async (home) => {
      answered.push(home);
      return 'http://127.0.0.1:8762';
    },
  });
  const home = join(dirname(first.home), 'cardea-example-new-org') as HomePath;
  expect(added).toEqual({
    state: 'ready',
    name: 'Example New Org',
    address: 'http://127.0.0.1:8762/',
    page: 'http://127.0.0.1:8762/ui/start',
  });
  expect(answered).toEqual([home]);

  // A home of its own, with no receptionist and a token of its own.
  expect(isInitialised(home)).toBe(true);
  expect(await first.services.listReceptionists(home)).toEqual([]);
  expect(readFileSync(secretsPath(home), 'utf8')).not.toBe(readFileSync(secretsPath(first.home), 'utf8'));
  expect(readdirSync(home)).not.toContain('receptionists');

  // Its own service, ports of its own, and none of this process's listener settings.
  const unit = local.files.get(unitFilePath.service(`cardea-${homeTag(home)}`)) ?? '';
  expect(unit).toContain(`Environment=CARDEA_HOME=${home}`);
  expect(unit).toContain('Environment=CARDEA_PORT=8762');
  expect(unit).not.toContain('CARDEA_PUBLIC_HOST');
  expect(unit).not.toContain('41000');
  expect(unit).not.toContain(first.home);

  expect(list.read()).toEqual([{ name: 'Example New Org', address: localAddress(8762) }]);
});

it('gives the command that starts it where this install runs as no service', async () => {
  const { local, first, list } = await firstHome(false);
  const where = first.services.where;
  if (where === undefined) throw new Error('no where services');
  list.remember({ name: 'Example Other Org', address: localAddress(8762) });
  const before = [...local.files.keys()];
  const added = await addOrganisation('Example New Org', {
    home: first.home,
    ownPort: 8752,
    list,
    where,
    prepare: prepareInstance,
    answers: async () => undefined,
  });
  const home = join(dirname(first.home), 'cardea-example-new-org');
  expect(added).toEqual({
    state: 'terminal',
    name: 'Example New Org',
    address: 'http://127.0.0.1:8772/',
    page: 'http://127.0.0.1:8772/ui/start',
    command: `CARDEA_HOME='${home}' CARDEA_PORT=8772 CARDEA_PUBLIC_DEFAULT_PORT=8773 CARDEA_VOICE_PORT_BASE=30300 cardea start`,
  });
  expect([...local.files.keys()]).toEqual(before);
  expect(isInitialised(home as HomePath)).toBe(true);
});

it('names a free folder from the organisation name and never reuses one', async () => {
  const { first, list } = await firstHome(false);
  expect(folderSlug('Example & Co. GmbH')).toBe('example-co-gmbh');
  expect(folderSlug('***')).toBe('organisation');
  const deps = { home: first.home, ownPort: 8752, list, prepare: prepareInstance, answers: async () => undefined };
  await addOrganisation('Example Org', deps);
  expect(newHomeFolder(first.home, 'Example Org')).toBe(join(dirname(first.home), 'cardea-example-org-2'));
  await expect(addOrganisation(' \n ', deps)).rejects.toThrow('name');
});

it('passes over ports another program of this computer listens on', async () => {
  // 8762 is held by something else, and so is the port after 8772.
  const portFree: PortFree = async (port) => port !== 8762 && port !== 8773;
  const { local, first, list } = await firstHome(true, portFree);
  const deps = { home: first.home, ownPort: 8752, list, prepare: prepareInstance, portFree };
  const added = await addOrganisation('Example New Org', {
    ...deps,
    ...(first.services.where === undefined ? {} : { where: first.services.where }),
    answers: async () => 'http://127.0.0.1:8782',
  });
  expect(added).toMatchObject({ state: 'ready', address: 'http://127.0.0.1:8782/' });
  const home = join(dirname(first.home), 'cardea-example-new-org') as HomePath;
  expect(local.files.get(unitFilePath.service(`cardea-${homeTag(home)}`))).toContain('CARDEA_PUBLIC_DEFAULT_PORT=8783');

  // With no service of its own, the command names free ports too; 8782 is now a listed Cardea.
  const byHand = await addOrganisation('Example Third Org', { ...deps, answers: async () => undefined });
  expect(byHand).toMatchObject({ state: 'terminal', address: 'http://127.0.0.1:8792/' });
});

it('sees that a port is held, and free again after', async () => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  expect(await probePort(port)).toBe(false);
  await new Promise((done) => server.close(done));
  expect(await probePort(port)).toBe(true);
});
