// Cardea starts at sign-in on Windows (PANT-3728): a scheduled task of the person's own account, else the
// Startup folder. Windows is injected (platform, environment, files, programs), so this runs on Linux with no
// network and no real Task Scheduler. That it works on a real Windows computer is `windows-sign-in-task` in
// docs/live-checks.yaml, not run.
import { describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import type { HostResult } from '../../src/where/host.js';
import { createWhereServices, WINDOWS_HAS_NO_SYSTEMD, WINDOWS_ONE_HOME } from '../../src/where/services.js';
import { launcherValue, signInHome, startupLauncherPath, taskLauncherPath } from '../../src/where/sign-in-paths.js';
import {
  installSignIn,
  launcherScript,
  NOT_WINDOWS,
  removeSignIn,
  SignInError,
  type SignInHost,
  signInName,
  signInPort,
  signInState,
  taskXml,
  utf16,
} from '../../src/where/sign-in-task.js';

const ENV = {
  SystemRoot: 'C:\\Windows',
  LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local',
  APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
  USERPROFILE: 'C:\\Users\\someone',
  USERNAME: 'someone',
  USERDOMAIN: 'DESKTOP',
};
const HOME = 'C:\\Users\\someone\\AppData\\Local\\Cardea' as HomePath;
const SCHTASKS = 'C:\\Windows\\System32\\schtasks.exe';
const WSCRIPT = 'C:\\Windows\\System32\\wscript.exe';
const TASK_LAUNCHER = 'C:\\Users\\someone\\AppData\\Local\\Cardea Launcher\\Cardea.vbs';
const STARTUP_LAUNCHER =
  'C:\\Users\\someone\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Cardea.vbs';
const LAYOUT = {
  node: 'C:\\Program Files\\Cardea\\node.exe',
  cli: 'C:\\Program Files\\Cardea\\app\\dist\\cli\\main.js',
};

interface Fake extends SignInHost {
  files: Map<string, string | Uint8Array>;
  /** Every file written, in order, as it was written (the task file is removed right after use). */
  written: Array<[string, string | Uint8Array]>;
  ran: string[];
  launched: string[];
}

/** A Windows that answers each program by the start of its command line; unknown commands fail. */
function fakeWindows(answers: Record<string, Partial<HostResult>> = {}, platform: NodeJS.Platform = 'win32'): Fake {
  const files = new Map<string, string | Uint8Array>();
  const written: Array<[string, string | Uint8Array]> = [];
  const ran: string[] = [];
  const launched: string[] = [];
  return {
    platform,
    env: { ...ENV },
    files,
    written,
    ran,
    launched,
    async run(file, args) {
      const line = [file, ...args].join(' ');
      ran.push(line);
      const answer = Object.entries(answers).find(([prefix]) => line.startsWith(prefix))?.[1];
      return { code: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.', ...answer };
    },
    writeFile(path, data) {
      files.set(path, data);
      written.push([path, data]);
    },
    readFile(path) {
      const data = files.get(path);
      return data === undefined ? undefined : typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    },
    remove(path) {
      files.delete(path);
    },
    launch(file, args) {
      launched.push([file, ...args].join(' '));
    },
  };
}

const deps = (host: SignInHost, running = false) => ({ host, running: () => running });
const created = { [`${SCHTASKS} /Create`]: { code: 0, stderr: '' }, [`${SCHTASKS} /Run`]: { code: 0, stderr: '' } };

describe('the sign-in task on Windows', () => {
  it('makes a scheduled task of the user, with no administrator, and starts Cardea in the background', async () => {
    const host = fakeWindows(created);
    const result = await installSignIn(HOME, LAYOUT, deps(host));

    expect(result.service).toEqual({
      kind: 'taskscheduler',
      installed: true,
      enabled: true,
      active: true,
      starts_at_boot: false,
    });
    const definition = 'C:\\Users\\someone\\AppData\\Local\\Cardea Launcher\\Cardea.xml';
    expect(host.ran).toEqual([`${SCHTASKS} /Create /TN Cardea /XML ${definition} /F`, `${SCHTASKS} /Run /TN Cardea`]);
    // The task file was there for schtasks only; the launcher stays.
    expect(host.files.has(definition)).toBe(false);
    expect([...host.files.keys()]).toEqual([TASK_LAUNCHER]);
    expect(host.launched).toEqual([]);
    expect(result.lines.join('\n')).toContain('Cardea starts when DESKTOP\\someone signs in to Windows');
    expect(result.lines.join('\n')).toContain('not when the computer starts');
  });

  it('writes the task file as UTF-16 with its mark: sign-in trigger, normal rights, queued instances, the hidden launcher', async () => {
    const host = fakeWindows(created);
    await installSignIn(HOME, LAYOUT, deps(host));
    const [, bytes] = host.written.find(([path]) => path.endsWith('.xml')) ?? [];
    expect(bytes).toBeInstanceOf(Uint8Array);
    const raw = Buffer.from(bytes as Uint8Array);
    expect([...raw.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    const text = raw.subarray(2).toString('utf16le');
    expect(text).toContain('encoding="UTF-16"');
    expect(text).toContain('<LogonTrigger><Enabled>true</Enabled><UserId>DESKTOP\\someone</UserId></LogonTrigger>');
    expect(text).toContain('<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>');
    expect(text).toContain('<MultipleInstancesPolicy>Queue</MultipleInstancesPolicy>');
    expect(text).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(text).toContain('<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>');
    expect(text).toContain(`<Command>${WSCRIPT}</Command>`);
    expect(text).toContain(`<Arguments>//B //NoLogo &quot;${TASK_LAUNCHER}&quot;</Arguments>`);
    expect(text).not.toMatch(/HighestAvailable|<Password>/);
  });

  it('the launcher sets the home and who runs it, starts Node with no window and waits; it holds no secret', async () => {
    const host = fakeWindows(created);
    await installSignIn(HOME, { ...LAYOUT, env: { CARDEA_PORT: '8760', OPENAI_API_KEY: 'sk-secret' } }, deps(host));
    const text = host.readFile(TASK_LAUNCHER) ?? '';
    expect(launcherValue(text, 'CARDEA_HOME')).toBe(HOME);
    expect(launcherValue(text, 'CARDEA_SUPERVISOR')).toBe('taskscheduler');
    expect(launcherValue(text, 'CARDEA_SIGN_IN_NAME')).toBe('Cardea');
    expect(launcherValue(text, 'CARDEA_LAUNCHER')).toBe(TASK_LAUNCHER);
    expect(launcherValue(text, 'CARDEA_PORT')).toBe('8760');
    expect(text).not.toContain('sk-secret');
    expect(text).toContain(`WScript.Quit shell.Run("""${LAYOUT.node}"" ""${LAYOUT.cli}"" start", 0, True)`);
    expect(text).toContain('\r\n');
    expect(text).not.toMatch(/\/bin\/sh|cmd\.exe/);
    expect(signInPort(HOME, host)).toBe(8760);
  });

  it('where Windows refuses the task, puts the launcher in the Startup folder and says why', async () => {
    const host = fakeWindows({
      [`${SCHTASKS} /Create`]: { code: 1, stderr: 'ERROR: Access is denied.' },
    });
    const result = await installSignIn(HOME, LAYOUT, deps(host));

    expect(result.service.kind).toBe('startup');
    expect([...host.files.keys()]).toEqual([STARTUP_LAUNCHER]);
    expect(launcherValue(host.readFile(STARTUP_LAUNCHER) ?? '', 'CARDEA_SUPERVISOR')).toBe('startup');
    expect(launcherValue(host.readFile(STARTUP_LAUNCHER) ?? '', 'CARDEA_LAUNCHER')).toBe(STARTUP_LAUNCHER);
    expect(host.launched).toEqual([`${WSCRIPT} //B //NoLogo ${STARTUP_LAUNCHER}`]);
    expect(host.ran.some((line) => line.includes('/Run'))).toBe(false);
    expect(result.lines[0]).toBe(
      'Windows did not let this user make a scheduled task (schtasks exit 1: ERROR: Access is denied.).',
    );
    expect(result.lines[1]).toContain('Startup folder');
  });

  it('leaves a Cardea that already runs on the home running, and starts nothing else', async () => {
    const host = fakeWindows(created);
    const result = await installSignIn(HOME, LAYOUT, deps(host, true));
    expect(host.ran.some((line) => line.includes('/Run'))).toBe(false);
    expect(host.launched).toEqual([]);
    expect(result.lines.join('\n')).toContain('already runs on this home');
  });

  it('a task made after a Startup launcher takes its place, so sign-in never starts two', async () => {
    const host = fakeWindows(created);
    host.files.set(STARTUP_LAUNCHER, 'old');
    await installSignIn(HOME, LAYOUT, deps(host));
    expect(host.files.has(STARTUP_LAUNCHER)).toBe(false);
  });

  it('says plainly when the task was made but did not start', async () => {
    const host = fakeWindows({
      [`${SCHTASKS} /Create`]: { code: 0 },
      [`${SCHTASKS} /Run`]: { code: 5, stderr: 'ERROR: x' },
    });
    await expect(installSignIn(HOME, LAYOUT, deps(host))).rejects.toThrow(
      'The task Cardea was made but did not start (schtasks exit 5): ERROR: x',
    );
  });

  it('reads its state: the task, else the Startup launcher, else none; never claims it starts at boot', async () => {
    const host = fakeWindows();
    expect(await signInState(HOME, deps(host))).toBeNull();

    host.files.set(STARTUP_LAUNCHER, 'launcher');
    expect(await signInState(HOME, deps(host, true))).toEqual({
      kind: 'startup',
      installed: true,
      enabled: true,
      active: true,
      starts_at_boot: false,
    });

    const enabled = fakeWindows({
      [`${SCHTASKS} /Query /TN Cardea /XML`]: {
        code: 0,
        stdout: taskXml({ user: 'u', wscript: WSCRIPT, launcher: TASK_LAUNCHER, name: 'Cardea' }),
      },
    });
    expect(await signInState(HOME, deps(enabled))).toMatchObject({
      kind: 'taskscheduler',
      enabled: true,
      active: false,
    });

    const off = taskXml({ user: 'u', wscript: WSCRIPT, launcher: TASK_LAUNCHER, name: 'Cardea' }).replace(
      '    <Enabled>true</Enabled>',
      '    <Enabled>false</Enabled>',
    );
    const disabled = fakeWindows({ [`${SCHTASKS} /Query`]: { code: 0, stdout: off } });
    expect(await signInState(HOME, deps(disabled))).toMatchObject({ kind: 'taskscheduler', enabled: false });
  });

  it('removes the task and both launchers; a running Cardea keeps running', async () => {
    const host = fakeWindows({
      [`${SCHTASKS} /Query`]: { code: 0, stdout: '<Task/>' },
      [`${SCHTASKS} /Delete`]: { code: 0 },
    });
    host.files.set(TASK_LAUNCHER, 'launcher');
    expect(await removeSignIn(HOME, deps(host))).toEqual({ removed: true, kind: 'taskscheduler' });
    expect(host.ran).toContain(`${SCHTASKS} /Delete /TN Cardea /F`);
    expect(host.files.size).toBe(0);
    expect(host.ran.some((line) => /taskkill|\/End/.test(line))).toBe(false);

    expect(await removeSignIn(HOME, deps(fakeWindows()))).toEqual({ removed: false });
  });

  it('refuses plainly off Windows, and never passes silently', async () => {
    const host = fakeWindows(created, 'linux');
    await expect(installSignIn(HOME, LAYOUT, deps(host))).rejects.toThrow(NOT_WINDOWS);
    await expect(signInState(HOME, deps(host))).rejects.toThrow(SignInError);
    await expect(removeSignIn(HOME, deps(host))).rejects.toThrow(NOT_WINDOWS);
    expect(() => signInPort(HOME, host)).toThrow(NOT_WINDOWS);
    expect(host.ran).toEqual([]);
    expect(host.files.size).toBe(0);
  });

  it('refuses a path a launcher cannot hold, and a user Windows did not name, before writing anything', async () => {
    const host = fakeWindows(created);
    await expect(installSignIn(HOME, { ...LAYOUT, node: 'C:\\odd"name\\node.exe' }, deps(host))).rejects.toThrow(
      /plain absolute Windows path/,
    );
    await expect(installSignIn(HOME, { ...LAYOUT, cli: 'main.js' }, deps(host))).rejects.toThrow(/plain absolute/);
    const nobody = fakeWindows(created);
    nobody.env.USERNAME = undefined;
    await expect(installSignIn(HOME, LAYOUT, deps(nobody))).rejects.toThrow(/USERNAME/);
    const noFolders = fakeWindows(created);
    noFolders.env = { SystemRoot: 'C:\\Windows', USERNAME: 'someone' };
    await expect(installSignIn(HOME, LAYOUT, deps(noFolders))).rejects.toThrow(/LOCALAPPDATA/);
    expect([...host.files.keys(), ...nobody.files.keys(), ...noFolders.files.keys()]).toEqual([]);
  });

  it('names the first home Cardea and any other one by its folder and path, whatever the case', () => {
    expect(signInName(HOME, ENV)).toBe('Cardea');
    expect(signInName('c:\\users\\SOMEONE\\appdata\\local\\cardea\\', ENV)).toBe('Cardea');
    const other = signInName('D:\\Work\\Acme Home', ENV);
    expect(other).toMatch(/^Cardea-acme-home-[0-9a-f]{8}$/);
    expect(signInName('d:\\work\\acme home', ENV)).toBe(other);
    expect(signInName('D:\\Work\\Other', ENV)).not.toBe(other);
  });

  it('XML-escapes what it puts in the task file', () => {
    const text = taskXml({ user: 'A&B\\x<y>', wscript: WSCRIPT, launcher: 'C:\\a&b\\l.vbs', name: 'Cardea' });
    expect(text).toContain('<UserId>A&amp;B\\x&lt;y&gt;</UserId>');
    expect(text).toContain('C:\\a&amp;b\\l.vbs');
    expect(utf16('x').length).toBe(4);
  });
});

describe('the home a new window finds on Windows', () => {
  it('is the one the first launcher runs: the task one first, then the Startup one', () => {
    const files = new Map<string | undefined, string>();
    const read = (path: string | undefined) => files.get(path);
    expect(signInHome(ENV, read)).toBeUndefined();
    const launcher = (home: string) =>
      launcherScript({
        home,
        node: LAYOUT.node,
        cli: LAYOUT.cli,
        name: 'Cardea',
        kind: 'startup',
        launcher: STARTUP_LAUNCHER,
      });
    files.set(startupLauncherPath(ENV, 'Cardea'), launcher('E:\\Data\\Cardea'));
    expect(signInHome(ENV, read)).toBe('E:\\Data\\Cardea');
    files.set(taskLauncherPath(ENV, 'Cardea'), launcher('D:\\Cardea Home'));
    expect(signInHome(ENV, read)).toBe('D:\\Cardea Home');
    files.set(taskLauncherPath(ENV, 'Cardea'), 'env("CARDEA_HOME") = "relative"');
    expect(signInHome(ENV, read)).toBe('E:\\Data\\Cardea');
  });
});

describe('the where services on Windows', () => {
  const where = (host: Fake, platform?: NodeJS.Platform) =>
    createWhereServices({
      version: '0.0.0-test',
      signIn: host,
      ...(platform ? { platform } : {}),
      node: LAYOUT.node,
      cli: LAYOUT.cli,
      running: () => false,
      local: {
        where: 'this machine',
        run: async (argv) => {
          host.ran.push(`local ${argv.join(' ')}`);
          return { code: 1, stdout: '', stderr: '' };
        },
      },
    });

  it('install with no kind makes the sign-in task, and never runs sh or systemctl', async () => {
    const host = fakeWindows(created);
    const services = where(host);
    expect(services.defaultKind).toBe('taskscheduler');
    const result = await services.installService(HOME);
    expect(result.service.kind).toBe('taskscheduler');
    expect(host.ran.filter((line) => line.startsWith('local '))).toEqual([]);
  });

  it('refuses systemd, Podman and a second home plainly on Windows', async () => {
    const services = where(fakeWindows(created));
    await expect(services.installService(HOME, 'systemd')).rejects.toThrow(WINDOWS_HAS_NO_SYSTEMD);
    await expect(services.installService(HOME, 'podman')).rejects.toThrow(WINDOWS_HAS_NO_SYSTEMD);
    await expect(services.installService(HOME, 'taskscheduler', { fresh: true })).rejects.toThrow(WINDOWS_ONE_HOME);
  });

  it('state, port and remove go through the task', async () => {
    const host = fakeWindows({
      ...created,
      [`${SCHTASKS} /Query`]: { code: 0, stdout: '<Task/>' },
      [`${SCHTASKS} /Delete`]: { code: 0 },
    });
    const services = where(host);
    await services.installService(HOME);
    expect(await services.serviceState(HOME)).toMatchObject({ kind: 'taskscheduler', starts_at_boot: false });
    expect(await services.servicePort(HOME)).toBe(8752);
    const removed = await services.removeService(HOME);
    expect(removed.removed).toBe(true);
    expect(removed.lines[0]).toContain('scheduled task');
  });

  it('off Windows the task kinds refuse and systemd stays the default, as before', async () => {
    const host = fakeWindows(created, 'linux');
    const services = where(host, 'linux');
    expect(services.defaultKind).toBe('systemd');
    await expect(services.installService(HOME, 'taskscheduler')).rejects.toThrow(NOT_WINDOWS);
    expect(host.files.size).toBe(0);
  });
});
