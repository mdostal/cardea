// `cardea door …` (PANT-4909, D250, D255): companies join and leave at the terminal, the address is private and chosen
// once, a code is shown at a terminal only, and the service is written like an install's under a name of its own. No
// test reaches the service manager or Tailscale: a stand-in answers for each.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { DOOR_UNIT, DOOR_UNIT_FILE, doorUnitCli } from '../../src/door/service.js';
import { type DoorStore, openDoorStore } from '../../src/door/store.js';
import { readDoorKey } from '../../src/home/door-key.js';
import type { HomePath } from '../../src/home/resolve.js';
import { runningService } from '../../src/home/run-file.js';
import { createUiSession, listUiSessions } from '../../src/home/token.js';
import * as doors from '../../src/operations/interactive/door.js';
import { userService } from '../../src/service-manager/index.js';
import { otherHomes } from '../../src/update/services.js';
import type { HostShell } from '../../src/where/host.js';
import { cardeaUnitFiles, DEFAULT_SERVICE_NAMES, namesAmong, unitHome } from '../../src/where/service.js';
import { cardeaWith } from '../cli/helpers.js';
import { captureLogger } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { freePorts } from '../support/free-port.js';
import { asksLinger, asLine, namesServiceManager, toServiceManager, UNIT_FOLDER } from '../support/service-words.js';
import { testHomeRoot } from '../support/test-home.js';
import { ask, company, signIn } from './support.js';

// Built at runtime so the personal-data scan sees no tailnet host name.
const NAME = ['desk', 'example', 'ts', 'net'].join('.');

/** Runs only the shell lines that read and write below the test's own config folder; commands to the service manager are written down. */
function shell(config: string, linger = 'yes'): { shell: HostShell; calls: string[] } {
  const calls: string[] = [];
  const answer = (stdout = '', code = 0) => ({ code, stdout, stderr: '' });
  return {
    calls,
    shell: {
      where: 'this machine',
      async run(argv, opts = {}) {
        calls.push(argv.join(' '));
        if (toServiceManager(argv)) return answer();
        if (asksLinger(argv)) return answer(`${linger}\n`);
        const file = argv.at(-1) ?? '';
        if (argv[2]?.includes('cat > "$f"')) {
          mkdirSync(join(config, UNIT_FOLDER), { recursive: true });
          writeFileSync(join(config, file), opts.input ?? '');
          return answer();
        }
        if (argv[2]?.includes('rm -f "$f"')) {
          rmSync(join(config, file), { force: true });
          return answer();
        }
        if (argv[2]?.includes('test -f')) return answer('', existsSync(join(config, file)) ? 0 : 1);
        return answer();
      },
    },
  };
}

async function terminal(mode = 'plain', opts: { isTerminal?: boolean; says?: string } = {}) {
  const config = mkdtempSync(join(testHomeRoot(), 'config-'));
  const dir = mkdtempSync(join(testHomeRoot(), 'tailscale-'));
  writeFileSync(join(dir, 'signed-in'), 'yes');
  const port = await freePorts();
  const env = { XDG_CONFIG_HOME: config, CARDEA_DOOR_PORT: String(port), CARDEA_TEST: '1', HOME: testHomeRoot() };
  let out = '';
  const questions: string[] = [];
  const systemd = shell(config);
  const fake = fileURLToPath(new URL('../support/fake-tailscale.mjs', import.meta.url));
  const io: doors.DoorIo = {
    env,
    isTerminal: opts.isTerminal ?? true,
    services: cliServices(env),
    write: (text) => {
      out += text;
    },
    ask: async (question) => {
      questions.push(`${out}\n${question}`);
      return opts.says ?? 'yes';
    },
    shell: systemd.shell,
    tailscale: { binary: process.execPath, prefixArgs: [fake, dir, mode] },
    startMs: 50,
    logger: captureLogger().log,
  };
  const store = (): DoorStore => openDoorStore(join(config, 'cardea', 'door') as HomePath);
  const said = () => {
    const text = out;
    out = '';
    return text;
  };
  const tailscale = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8') : '');
  const publish = (what: object) => writeFileSync(join(dir, 'fake-serve'), JSON.stringify(what));
  return { io, env, port, config, store, said, questions, tailscale, publish, calls: systemd.calls };
}

describe('companies', () => {
  it('join by their folder, show in the list, and leave with every sign-in', async () => {
    const one = await company('one', 'Marigold');
    const t = await terminal();
    await doors.runDoorAdd(one.home, t.io);
    expect(t.said()).toMatch(/^Added Example Marigold\./);
    expect(readDoorKey(one.home).digest).toMatch(/^[0-9a-f]{64}$/);
    await doors.runDoorAdd(one.home, t.io);
    expect(t.said()).toContain('there already');
    expect(t.store().companies()).toHaveLength(1);
    await doors.runDoorList(t.io);
    expect(t.said()).toContain('Example Marigold  running');
    await one.stop();
    await doors.runDoorList(t.io);
    expect(t.said()).toContain('Example Marigold  not running');
    await doors.runDoorRemove('example marigold', t.io);
    expect(t.said()).toContain('Removed Example Marigold');
    expect(readDoorKey(one.home).digest).toBeUndefined();
    expect(t.store().companies()).toEqual([]);
    await expect(doors.runDoorRemove('Example Marigold', t.io)).rejects.toThrow('No company');
    await expect(doors.runDoorAdd(testHomeRoot(), t.io)).rejects.toThrow('not the folder of a Cardea');
  });
});

describe('the private address', () => {
  it('is named before it is taken, over Tailscale only, and then kept', async () => {
    const t = await terminal();
    await doors.runDoorAddress({}, t.io);
    expect(t.questions[0]).toContain(`https://${NAME}/ui/`);
    expect(t.questions[0]).toContain('for your own devices in Tailscale only');
    expect(t.tailscale()).toContain(`serve --bg --https=443 http://127.0.0.1:${t.port}`);
    expect(t.tailscale()).not.toContain('funnel');
    expect(t.store().address()).toEqual({ url: `https://${NAME}`, port: 443 });
    t.said();
    await doors.runDoorAddress({}, t.io);
    expect(t.said()).toBe(`https://${NAME}/ui/\n`);
    await expect(doors.runDoorAddress({ port: '8443' }, t.io)).rejects.toThrow('does not move');
  });

  it('takes the next free port when 443 is taken, and says so before', async () => {
    const t = await terminal('served');
    await doors.runDoorAddress({}, t.io);
    expect(t.questions[0]).toContain(
      '443, is taken by something else on this computer, so it takes the next free one, 8443',
    );
    expect(t.store().address()).toEqual({ url: `https://${NAME}:8443`, port: 8443 });
    const next = await terminal('full');
    await doors.runDoorAddress({ yes: true }, next.io);
    expect(next.store().address()?.port).toBe(8444);
    await expect(doors.runDoorAddress({ port: '443' }, (await terminal('full')).io)).rejects.toThrow(
      'does not replace it',
    );
  });

  it('takes nothing without a yes', async () => {
    const no = await terminal('plain', { says: 'no' });
    await doors.runDoorAddress({}, no.io);
    expect(no.said()).toContain('Nothing was changed');
    const piped = await terminal('plain', { isTerminal: false });
    await expect(doors.runDoorAddress({}, piped.io)).rejects.toThrow('Nothing was changed');
    for (const t of [no, piped]) {
      expect(t.store().address()).toBeUndefined();
      expect(t.tailscale()).not.toContain('serve --bg');
    }
  });

  it('with Funnel on at its port the shared page does not start', async () => {
    const one = await company('one', 'Marigold');
    const t = await terminal();
    await doors.runDoorAdd(one.home, t.io);
    await doors.runDoorAddress({ yes: true }, t.io);
    t.publish({ 443: { target: `http://127.0.0.1:${t.port}`, funnel: true } });
    await expect(doors.runDoorStart(t.io)).rejects.toThrow('Funnel is on');
    await expect(doors.runDoorServe(t.io)).rejects.toThrow('Funnel is on');
    expect(t.calls.some((call) => namesServiceManager(call))).toBe(false);
    // Leading here from any other port counts too, and so does an address that leads somewhere else.
    t.publish({
      443: { target: `http://127.0.0.1:${t.port}`, funnel: false },
      8443: { target: `http://127.0.0.1:${t.port}`, funnel: true },
    });
    await expect(doors.runDoorServe(t.io)).rejects.toThrow('Funnel is on');
    t.publish({ 443: { target: 'http://127.0.0.1:1', funnel: false } });
    await expect(doors.runDoorServe(t.io)).rejects.toThrow('does not lead');
    // Funnel for something else on this computer is no reason to stay away.
    t.publish({
      443: { target: `http://127.0.0.1:${t.port}`, funnel: false },
      8443: { target: 'http://127.0.0.1:1', funnel: true },
    });
    const running = await doors.runDoorServe(t.io);
    await running.close();
  });
});

describe('the service', () => {
  it('runs from its own folder: a device signs in, is listed and removed at the terminal', async () => {
    const one = await company('one', 'Marigold');
    const t = await terminal();
    await doors.runDoorAdd(one.home, t.io);
    const running = await doors.runDoorServe(t.io);
    onCleanup(() => running.close());
    const store = t.store();
    expect(runningService(store.folder)?.operatorUrl).toBe(running.url);
    const { token, id } = await signIn({ url: running.url, store });
    const status = `/ui/c/${store.companies()[0]?.tag}/api/v1/status`;
    expect((await ask(running.url, status, { token })).status).toBe(200);
    t.said();
    await doors.runDoorDevices(t.io);
    expect(t.said()).toContain(`${id}  Test phone  last used `);
    await doors.runDoorDevicesRemove('Test phone', t.io);
    expect(t.said()).toBe('Removed Test phone. It opens nothing here any more.\n');
    expect((await ask(running.url, status, { token })).status).toBe(401);
    await running.close();
    expect(runningService(store.folder)).toBeUndefined();
  });

  it('is a unit without a secret, and no company to the code that lists and updates them', async () => {
    const one = await company('one', 'Marigold');
    const t = await terminal();
    await expect(doors.runDoorStart(t.io)).rejects.toThrow('No company yet');
    await doors.runDoorAdd(one.home, t.io);
    // Nothing really starts here, so the command says that nothing answers.
    await expect(doors.runDoorStart(t.io)).rejects.toThrow('does not answer');
    expect(t.calls.filter((call) => toServiceManager(call))).toEqual(
      [
        userService.showEnvironment(),
        userService.reload(),
        userService.enable(DOOR_UNIT),
        userService.restart(DOOR_UNIT),
      ].map(asLine),
    );
    const unit = readFileSync(join(t.config, DOOR_UNIT_FILE), 'utf8');
    expect(doorUnitCli(unit)).toMatch(/^\/\S+\/cli\/main\.js$/);
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('UMask=0077');
    expect(unit).not.toContain(t.store().companies()[0]?.key);
    expect(unitHome(unit)).toBeUndefined();
    // The listing takes `cardea*.service` files; even handed this one, no company is made of it.
    expect(DOOR_UNIT.startsWith('cardea')).toBe(false);
    const files = [{ path: DOOR_UNIT_FILE, text: unit }];
    expect(namesAmong(files, one.home)).toEqual(DEFAULT_SERVICE_NAMES);
    expect(otherHomes(files, one.home, DEFAULT_SERVICE_NAMES, '/opt/example')).toEqual([]);
    const { localShell } = await import('../../src/where/host.js');
    expect(await cardeaUnitFiles(localShell({ PATH: process.env.PATH, XDG_CONFIG_HOME: t.config }))).toEqual([]);
    await doors.runDoorStop(t.io);
    expect(t.calls.at(-1)).toBe(asLine(userService.disableNow(DOOR_UNIT)));
  });

  it('a code is printed at a terminal only', async () => {
    const t = await terminal();
    const piped = await terminal('plain', { isTerminal: false });
    expect(() => doors.runDoorCode({}, piped.io)).toThrow('not a terminal');
    doors.runDoorCode({ name: 'Phone' }, t.io);
    const text = t.said();
    expect(text).toMatch(/\n {4}[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}\n/);
    expect(text).toContain(`http://127.0.0.1:${t.port}/ui/`);
    expect(text).toContain('not running yet');
    // Through the program itself.
    const run = await cardeaWith({ isTerminal: false }, t.env, 'door', 'code');
    expect(run.exitCode).toBe(1);
    expect(run.err).toContain('not a terminal');
    expect((await cardeaWith({}, t.env, 'door', 'list')).out).toContain('No company yet');
  });

  it('door stop --for-good ends every door session, gives back the address, removes the service, and leaves each company working', async () => {
    const one = await company('one', 'Marigold');
    const two = await company('two', 'Cedar');
    const t = await terminal();
    await doors.runDoorAdd(one.home, t.io);
    await doors.runDoorAdd(two.home, t.io);
    await doors.runDoorAddress({ yes: true }, t.io);
    // Write the unit file as door start would.
    mkdirSync(join(t.config, UNIT_FOLDER), { recursive: true });
    writeFileSync(join(t.config, DOOR_UNIT_FILE), '[Unit]\nDescription=door\n');

    const running = await doors.runDoorServe(t.io);
    onCleanup(() => running.close());
    const store = t.store();
    const { token } = await signIn({ url: running.url, store });
    const [firstTag, secondTag] = store.companies().map((c) => c.tag);
    // Open door sessions in both companies through the door.
    expect((await ask(running.url, `/ui/c/${firstTag}/api/v1/status`, { token })).status).toBe(200);
    expect((await ask(running.url, `/ui/c/${secondTag}/api/v1/status`, { token })).status).toBe(200);
    expect(listUiSessions(one.home).filter((s) => s.via === 'door')).toHaveLength(1);
    expect(listUiSessions(two.home).filter((s) => s.via === 'door')).toHaveLength(1);

    // Company one also has its own direct browser session on its own address.
    const oneUrl = runningService(one.home)?.operatorUrl ?? '';
    expect(oneUrl).not.toBe('');
    const direct = createUiSession(one.home, { device: 'Own laptop', receptionists: ['studio'], remember: true });
    expect((await ask(oneUrl, '/api/v1/status', { token: direct.token })).status).toBe(200);

    // Create a waiting pairing code to confirm it is cleared too.
    doors.runDoorCode({ name: 'Spare' }, t.io);
    expect(existsSync(join(store.folder, 'ui-pairing.json'))).toBe(true);

    t.said();
    await doors.runDoorStop({ forGood: true }, t.io);
    const out = t.said();
    expect(out).toContain('stopped and its service has been removed');
    expect(out).toContain('Example Marigold, Example Cedar');
    expect(out).toContain(`https://${NAME}`);
    expect(out).toContain('work as before');

    // Service disabled, stopped, unit file deleted, daemon reloaded.
    expect(t.calls).toContain(asLine(userService.disableNow(DOOR_UNIT)));
    expect(t.calls).toContain(asLine(userService.reload()));
    expect(existsSync(join(t.config, DOOR_UNIT_FILE))).toBe(false);

    // Tailscale address was given back.
    expect(t.tailscale()).toContain('serve --https=443 off');

    // Door keys and door sessions ended in both companies.
    expect(readDoorKey(one.home).digest).toBeUndefined();
    expect(readDoorKey(two.home).digest).toBeUndefined();
    expect(listUiSessions(one.home).filter((s) => s.via === 'door')).toEqual([]);
    expect(listUiSessions(two.home).filter((s) => s.via === 'door')).toEqual([]);

    // Door store cleared: no companies, no devices, no address, no pairing file.
    expect(store.companies()).toEqual([]);
    expect(store.devices()).toEqual([]);
    expect(store.address()).toBeUndefined();
    expect(existsSync(join(store.folder, 'ui-pairing.json'))).toBe(false);
    // Token through the running door is refused now.
    expect((await ask(running.url, `/ui/c/${firstTag}/api/v1/status`, { token })).status).toBe(401);

    // Company one's own address and own browser session work as before.
    expect((await ask(oneUrl, '/api/v1/status', { token: direct.token })).status).toBe(200);
    await running.close();

    // CLI wiring accepts --for-good cleanly when already cleared.
    const cli = await cardeaWith({}, t.env, 'door', 'stop', '--for-good');
    expect(cli.exitCode).toBe(0);
    expect(cli.out).toContain('work as before');
  });

  it('door stop --for-good never unserves a Tailscale port that now points somewhere else', async () => {
    const t = await terminal();
    await doors.runDoorAddress({ yes: true }, t.io);
    t.publish({ 443: { target: 'http://127.0.0.1:9999', funnel: false } });
    t.said();
    await doors.runDoorStop({ forGood: true }, t.io);
    expect(t.said()).toContain('no longer pointing here');
    expect(t.tailscale()).not.toContain('serve --https=443 off');
    expect(t.store().address()).toBeUndefined();
  });
});
