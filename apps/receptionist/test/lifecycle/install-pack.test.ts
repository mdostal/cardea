// Moving a whole install and back (PANT-2886): everything but keys travels, and two copies never both answer.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { INSTALL_SCOPE, Secret, secretKey } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GOOGLE_INSTALL } from '../../src/adapters/calendar/google/install.js';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { withRegistry } from '../../src/assistants/store.js';
import { writeMeetingBotEnvFile } from '../../src/character/voice.js';
import { secretHeld } from '../../src/core/adapters.js';
import { receptionistStatus } from '../../src/core/status.js';
import type { HomePath } from '../../src/home/resolve.js';
import { LOCAL_SETTING, registryTables, STAYS } from '../../src/lifecycle/install-pack.js';
import { userService } from '../../src/service-manager/index.js';
import { heldNumbers, movedAway, numbersRefusal } from '../../src/settings/standing.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SERVICE_UNIT, UNIT_FILES } from '../../src/where/service.js';
import { createWholeInstall } from '../../src/where/whole-install.js';
import { whereHome } from '../settings/where-harness.js';
import { fakeHost } from '../support/fake-host.js';
import { asLine, makesStartAgainHelper } from '../support/service-words.js';
import { testHomeRoot } from '../support/test-home.js';
import { ACCOUNT_KEY, alphaAnswers, request } from '../wizard/setup-support.js';

const KEY = 'test-account-key-0000-stays-here';
const BY = { actor: 'operator', via: 'cli' } as const;
const NUMBER = '+15550100123';

async function facts(home: HomePath) {
  const system = await openSystemStore(home);
  try {
    return {
      instance: system.instanceId,
      settings: await system.installSettings(),
      rows: await system.listReceptionists(),
    };
  } finally {
    await system.close();
  }
}

async function furnished() {
  const h = whereHome();
  const { where } = h.services;
  if (where === undefined) throw new Error('no where services');
  const made = await h.services.initInstance(
    h.home,
    request(alphaAnswers('studio'), { [ACCOUNT_KEY]: Secret.of(KEY) }),
  );
  expect(made).toMatchObject({ ok: true });
  await withRegistry(h.home, async (store) => {
    await store.run("update receptionists set operator_name = 'Front desk'");
    await store.run(
      `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route, bound)
       select ?, id, id, 'numbers.alpha', 'channel.alpha', 'PN1', 'route-kept-through-moves', 1 from receptionists`,
      [NUMBER],
    );
  });
  const system = await openSystemStore(h.home);
  await system.setInstallSetting('public_base_url', 'https://laptop.example', {});
  await system.close();
  mkdirSync(join(h.home, 'characters', 'chr_0123456789abcdef'), { recursive: true });
  writeFileSync(join(h.home, 'characters', 'chr_0123456789abcdef', 'note.txt'), 'library');
  mkdirSync(join(h.home, 'room-sound', 'own'), { recursive: true });
  writeFileSync(join(h.home, 'room-sound', 'own', 'kitchen.wav'), 'a sound of the operator');
  return { ...h, where };
}

function elsewhere(name: string, holds = false) {
  const local = fakeHost();
  const home = join(testHomeRoot(), name) as HomePath;
  return { home, whole: createWholeInstall({ local, holdsKey: async () => holds, running: () => false }) };
}

/** Every byte below a folder, for a "no key in it" check. */
function everything(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
    .join('\n');
}

describe('PANT-2886 moving a whole install', () => {
  it('decides for every registry table whether it travels', async () => {
    const h = await furnished();
    const tables = await withRegistry(h.home, registryTables);
    for (const table of Object.keys(STAYS)) expect(tables, table).toContain(table);
    // A new table travels by itself; one that must stay is named in STAYS with its reason.
    expect(tables).toContain('phone_lines');
    for (const key of ['public_base_url', 'tunnel.provider', 'operator_address.url', 'numbers.held', 'where.moved']) {
      expect(LOCAL_SETTING.test(key), key).toBe(true);
    }
  });

  it('goes there and comes back, with one copy answering at a time and no key in the folder', async () => {
    const h = await furnished();
    const before = await facts(h.home);
    const out = join(testHomeRoot(), 'carry');
    const { folder, pack } = await h.where.pack(h.home, { to: out, keep: false }, BY);
    expect(everything(folder)).not.toContain(KEY);
    expect(pack).toMatchObject({ moved: true, receptionists: [{ slug: 'studio' }] });

    // This one stopped, and a start does not wake it.
    const parked = await facts(h.home);
    expect(movedAway(parked.settings)).toBeDefined();
    expect((await receptionistStatus(h.home)).find((row) => row.slug === 'studio')?.state).toBe('blocked');

    const server = elsewhere('server');
    const done = await server.whole.unpack(server.home, { from: folder }, BY);
    expect(done).toMatchObject({ receptionists: ['studio'], answers: true });
    const there = await facts(server.home);
    expect(there.instance).toBe(before.instance);
    expect(there.rows[0]?.id).toBe(before.rows[0]?.id);
    expect(there.settings.public_base_url).toBeUndefined();
    expect(movedAway(there.settings)).toBeUndefined();
    expect(numbersRefusal(there.settings, there.rows[0]?.id ?? '')).toBeUndefined();
    expect(await withRegistry(server.home, (s) => s.all('select number, route, bound from phone_lines'))).toEqual([
      { number: NUMBER, route: 'route-kept-through-moves', bound: 0 },
    ]);
    expect(await withRegistry(server.home, (s) => s.get('select operator_name n from receptionists'))).toEqual({
      n: 'Front desk',
    });
    expect(existsSync(join(server.home, 'characters', 'chr_0123456789abcdef', 'note.txt'))).toBe(true);
    expect(readFileSync(join(server.home, 'room-sound', 'own', 'kitchen.wav'), 'utf8')).toBe('a sound of the operator');
    expect((await server.whole.standing(server.home)).keys).toEqual(pack.keys);

    // And back: the old home takes the newer copy, keeps its own address, and answers again.
    const back = await server.whole.pack(server.home, { to: out, keep: false }, BY);
    const home = await h.where.unpack(h.home, { from: back.folder }, BY);
    expect(home.setAside).toBeDefined();
    const again = await facts(h.home);
    expect(movedAway(again.settings)).toBeUndefined();
    expect(again.settings.public_base_url).toBe('https://laptop.example');
    expect(movedAway((await facts(server.home)).settings)).toBeDefined();
  });

  it('leaves the key file of the meeting bot behind, and names the sign-ins of the whole install (PANT-4235)', async () => {
    const h = await furnished();
    writeMeetingBotEnvFile(h.home, 'studio', Secret.of(KEY));
    const secrets = createLocalSecretBackend({ home: h.home, env: {} });
    await secrets.write(secretKey(INSTALL_SCOPE, GOOGLE_INSTALL, 'REFRESH_TOKEN'), 'grant-that-stays-here');

    const holdsKey = (home: HomePath, key: Parameters<typeof secretHeld>[2]) => secretHeld(home, {}, key);
    const here = createWholeInstall({ local: fakeHost(), holdsKey, running: () => false });
    const { folder, pack } = await here.pack(h.home, { to: join(testHomeRoot(), 'signed-in'), keep: false }, BY);
    expect(everything(folder)).not.toContain(KEY);
    expect(everything(folder)).not.toContain('grant-that-stays-here');
    const grant = { receptionist: INSTALL_SCOPE, adapter: GOOGLE_INSTALL, name: 'REFRESH_TOKEN' };
    expect(pack.keys).toContainEqual(grant);

    const server = elsewhere('signed-in-server');
    await server.whole.unpack(server.home, { from: folder }, BY);
    expect((await server.whole.standing(server.home)).keys).toContainEqual(grant);
  });

  it('a copy of an install that goes on answering leaves the numbers alone until a person says so', async () => {
    const h = await furnished();
    const { folder } = await h.where.pack(h.home, { to: join(testHomeRoot(), 'copy'), keep: true }, BY);
    expect(movedAway((await facts(h.home)).settings)).toBeUndefined();
    const server = elsewhere('second');
    await server.whole.unpack(server.home, { from: folder }, BY);
    const held = await facts(server.home);
    expect(heldNumbers(held.settings).size).toBe(1);
    expect((await server.whole.standing(server.home)).held).toEqual(['studio']);
    await server.whole.answer(server.home, BY);
    expect(heldNumbers((await facts(server.home)).settings).size).toBe(0);
  });

  it('refuses a home with receptionists of its own and leaves it as it was', async () => {
    const h = await furnished();
    const { folder } = await h.where.pack(h.home, { to: join(testHomeRoot(), 'x'), keep: true }, BY);
    const other = elsewhere('other');
    await other.whole.unpack(other.home, { from: folder }, BY);
    const before = await facts(other.home);
    await expect(other.whole.unpack(other.home, { from: folder }, BY)).rejects.toThrow('of its own');
    expect(await facts(other.home)).toEqual(before);
    expect(existsSync(join(other.home, 'set-aside'))).toBe(false);
  });

  it('puts the home back when a restore fails half-way', async () => {
    const h = await furnished();
    const { folder } = await h.where.pack(h.home, { to: join(testHomeRoot(), 'y'), keep: false }, BY);
    const before = await facts(h.home);
    const inner = JSON.parse(readFileSync(join(folder, 'install.json'), 'utf8')).receptionists[0].folder;
    writeFileSync(join(folder, inner, 'manifest.json'), '{}');
    await expect(h.where.unpack(h.home, { from: folder }, BY)).rejects.toThrow('manifest.json');
    expect(await facts(h.home)).toEqual(before);
  });

  it('does not pack while calls are live, and goes on answering when packing fails', async () => {
    const h = await furnished();
    const local = fakeHost();
    local.files.set(UNIT_FILES.systemd, '');
    local.active.add('cardea.service');
    const busy = createWholeInstall({ local, running: () => true, liveCalls: async () => 2 });
    await expect(busy.pack(h.home, { to: '/unused', keep: false }, BY)).rejects.toThrow('2 calls are live');
    const quiet = createWholeInstall({ local: fakeHost(), running: () => false });
    // Inside a git work tree a copy of callers' data is refused.
    await expect(quiet.pack(h.home, { to: process.cwd(), keep: false }, BY)).rejects.toThrow('git repository');
    const after = await facts(h.home);
    expect(movedAway(after.settings)).toBeUndefined();
    expect(after.rows[0]?.state).toBe('ready');
  });

  describe('PANT-4262 packing never leaves Cardea stopped', () => {
    const serving = () => {
      const local = fakeHost();
      local.files.set(UNIT_FILES.systemd, '');
      local.active.add('cardea.service');
      return { local, running: () => local.active.has('cardea.service') };
    };
    const lines = (local: ReturnType<typeof fakeHost>) => local.calls.map((call) => call.argv.join(' '));

    it('makes the helper that starts it again before it stops it, and parks it only once the copy is whole', async () => {
      const h = await furnished();
      const { local, running } = serving();
      const whole = createWholeInstall({ local, running, liveCalls: async () => 0 });
      const { folder } = await whole.pack(h.home, { to: join(testHomeRoot(), 'move'), keep: false }, BY);
      const ran = lines(local);
      const helper = ran.findIndex((line) => makesStartAgainHelper(line));
      const stop = ran.indexOf(asLine(userService.stop(SERVICE_UNIT)));
      expect(helper).toBeGreaterThan(-1);
      expect(helper).toBeLessThan(stop);
      expect(ran[helper]).toContain(`kill -0 ${process.pid} `);
      expect(ran[helper]?.endsWith(`exec ${asLine(userService.start(SERVICE_UNIT))}`)).toBe(true);
      expect(ran.lastIndexOf(asLine(userService.start(SERVICE_UNIT)))).toBeGreaterThan(stop);
      expect(movedAway((await facts(h.home)).settings)).toBeDefined();
      const server = elsewhere('moved');
      expect((await server.whole.unpack(server.home, { from: folder }, BY)).answers).toBe(true);
      expect(movedAway((await facts(server.home)).settings)).toBeUndefined();
    });

    it('stops nothing when the helper cannot be made', async () => {
      const h = await furnished();
      const { local, running } = serving();
      const run = local.run;
      local.run = async (argv, opts) =>
        makesStartAgainHelper(argv) ? { code: 1, stdout: '', stderr: 'no' } : run(argv, opts);
      const whole = createWholeInstall({ local, running, liveCalls: async () => 0 });
      const move = whole.pack(h.home, { to: join(testHomeRoot(), 'move'), keep: false }, BY);
      await expect(move).rejects.toThrow('Nothing was stopped');
      expect(lines(local)).not.toContain(asLine(userService.stop(SERVICE_UNIT)));
      expect(movedAway((await facts(h.home)).settings)).toBeUndefined();
    });

    it('a copy with keep stops nothing, also while a call is live', async () => {
      const h = await furnished();
      const { local, running } = serving();
      const whole = createWholeInstall({ local, running, liveCalls: async () => 1 });
      const { folder } = await whole.pack(h.home, { to: join(testHomeRoot(), 'copy'), keep: true }, BY);
      expect(existsSync(join(folder, 'install.json'))).toBe(true);
      expect(lines(local).filter((line) => makesStartAgainHelper(line) || /stop|start/.test(line))).toEqual([]);
    });
  });
});
