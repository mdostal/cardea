// Starting Cardea when the person signs in to Windows (PANT-3728, docs/research/windows-install.md 1.4 and ticket 6).
// Windows has no systemd: the service of a home there is a scheduled task of the person's own account, with a
// sign-in trigger, which a standard user may create for themselves without an administrator. Where Windows (or an
// organisation's policy) does not let them, the same launcher goes into their own Startup folder instead.
//
// The task runs `wscript.exe` on a small launcher, not `node.exe`: a console program started at sign-in opens a
// console window, and closing that window would end Cardea. The launcher starts Node with no window and waits for
// it, so the task runs as long as Cardea does. Its instances queue, so a restart after an update (cli/restart.ts)
// asks the task for a new instance, which starts as soon as this one ends.
//
// Everything that touches Windows is in `SignInHost`, which the tests inject: nothing here runs on Linux or macOS,
// and every function refuses there with a plain message. That this starts Cardea on a real Windows computer is
// `windows-sign-in-task` in docs/live-checks.yaml, not run.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { defaultHome } from '../home/resolve.js';
import type { HostResult } from './host.js';
import { listenEnv, ServiceError } from './service.js';
import { FIRST_SIGN_IN_NAME, launcherValue, startupLauncherPath, system32, taskLauncherPath } from './sign-in-paths.js';

/** How Cardea starts at sign-in on Windows: a scheduled task, else the Startup folder. */
export const SIGN_IN_KINDS = ['taskscheduler', 'startup'] as const;
export type SignInKind = (typeof SIGN_IN_KINDS)[number];

/** What `CARDEA_SUPERVISOR` says in a Cardea started by each kind's launcher. */
export const SUPERVISOR: Readonly<Record<SignInKind, string>> = { taskscheduler: 'taskscheduler', startup: 'startup' };

/** A plain refusal; a ServiceError, so every surface shows its message as it is. */
export class SignInError extends ServiceError {
  override name = 'SignInError';
}

export const NOT_WINDOWS =
  'The sign-in task is for Windows. On Linux, Cardea runs as a systemd user service (cardea where service install --kind systemd); on macOS, scripts/install writes a launchd agent.';

/** The parts of Windows this touches; tests inject them. */
export interface SignInHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Runs `file` (an absolute path) with `args`, no shell and no window, and waits for it. */
  run(file: string, args: readonly string[]): Promise<HostResult>;
  writeFile(path: string, data: string | Uint8Array): void;
  readFile(path: string): string | undefined;
  remove(path: string): void;
  /** Starts `file` with `args` on its own, with no window, and does not wait for it. */
  launch(file: string, args: readonly string[]): void;
}

export function defaultSignInHost(platform: NodeJS.Platform = process.platform, env = process.env): SignInHost {
  return {
    platform,
    env,
    run: (file, args) =>
      new Promise((resolve) => {
        const child = spawn(file, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout = (stdout + chunk.toString('utf8')).slice(0, 64 * 1024);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr = (stderr + chunk.toString('utf8')).slice(0, 64 * 1024);
        });
        child.on('error', (error) => resolve({ code: 127, stdout, stderr: `${file}: ${error.message}` }));
        child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
      }),
    writeFile: (path, data) => {
      mkdirSync(win32.dirname(path), { recursive: true });
      writeFileSync(path, data);
    },
    readFile: (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    remove: (path) => rmSync(path, { force: true }),
    launch: (file, args) => {
      spawn(file, [...args], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    },
  };
}

/** Reaches nothing: what the sign-in task sees under CARDEA_TEST when a test gives no host of its own. */
export function inertSignInHost(platform: NodeJS.Platform): SignInHost {
  return {
    platform,
    env: {},
    run: async (file) => ({ code: 127, stdout: '', stderr: `${file}: not run under CARDEA_TEST` }),
    writeFile: () => undefined,
    readFile: () => undefined,
    remove: () => undefined,
    launch: () => undefined,
  };
}

/** The programs the task and launcher run, from the Windows system folder, never looked up on PATH. */
export function windowsPrograms(env: NodeJS.ProcessEnv): { schtasks: string; wscript: string } {
  const folder = system32(env);
  return { schtasks: win32.join(folder, 'schtasks.exe'), wscript: win32.join(folder, 'wscript.exe') };
}

/** The arguments wscript runs a launcher with: no banner, no message boxes. */
export function wscriptArgs(launcher: string): string[] {
  return ['//B', '//NoLogo', launcher];
}

/** `Cardea` for the default home, `Cardea-<tag>` for any other, the tag from its folder name and a hash of its path. */
export function signInName(home: string, env: NodeJS.ProcessEnv): string {
  const resolved = win32.resolve(home).replace(/\\+$/, '');
  const first = win32.resolve(defaultHome({ env, platform: 'win32', path: win32 })).replace(/\\+$/, '');
  // Windows paths are not case-sensitive.
  if (resolved.toLowerCase() === first.toLowerCase()) return FIRST_SIGN_IN_NAME;
  const folder = win32
    .basename(resolved)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const hash = createHash('sha256').update(resolved.toLowerCase()).digest('hex').slice(0, 8);
  return `${FIRST_SIGN_IN_NAME}-${folder === '' ? 'home' : folder}-${hash}`;
}

/** A path or value a launcher or task file can hold: absolute where a path, no quote, no control character. */
function plain(value: string, what: string, path = true): string {
  if (/["\p{Cc}]/u.test(value) || (path && !/^[A-Za-z]:\\/.test(value))) {
    throw new SignInError(
      `${what} (${JSON.stringify(value)}) cannot go in the sign-in task; it must be a plain absolute Windows path.`,
    );
  }
  return value;
}

/** A VBScript string literal. */
const vbs = (value: string) => `"${value.replace(/"/g, '""')}"`;

export interface LauncherLayout {
  /** The instance home (`CARDEA_HOME`). */
  home: string;
  /** `node.exe` and the CLI entry (`dist\cli\main.js`). */
  node: string;
  cli: string;
  /** The task's (or Startup file's) name. */
  name: string;
  kind: SignInKind;
  /** Where the launcher itself is, so a restart can run it again. */
  launcher: string;
  /** Listener settings, from `LISTEN_VARIABLES` only. */
  env?: Readonly<Record<string, string>>;
}

/** The launcher: sets the home and listener settings, starts Node with no window and waits for it. Holds no secret. */
export function launcherScript(layout: LauncherLayout): string {
  const node = plain(layout.node, 'The Node program');
  const cli = plain(layout.cli, 'The Cardea program');
  const values: Record<string, string> = {
    CARDEA_HOME: plain(layout.home, 'The Cardea home'),
    CARDEA_SUPERVISOR: SUPERVISOR[layout.kind],
    CARDEA_SIGN_IN_NAME: plain(layout.name, 'The task name', false),
    CARDEA_LAUNCHER: plain(layout.launcher, 'The launcher'),
    ...listenEnv(layout.env ?? {}),
  };
  return [
    "' Written by Cardea (cardea where service install). Holds no secret.",
    "' Starts Cardea with no window and waits for it, so Windows sees it run as long as Cardea does.",
    'Option Explicit',
    'Dim shell, env',
    'Set shell = CreateObject("WScript.Shell")',
    'Set env = shell.Environment("Process")',
    ...Object.entries(values).map(([name, value]) => `env("${name}") = ${vbs(value)}`),
    `WScript.Quit shell.Run(${vbs(`"${node}" "${cli}" start`)}, 0, True)`,
    '',
  ].join('\r\n');
}

const xml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The signed-in user as Task Scheduler names them (`DOMAIN\user`), from the environment Windows gives every program. */
export function windowsUser(env: NodeJS.ProcessEnv): string {
  const user = env.USERNAME;
  if (user === undefined || user === '' || /[\\"\p{Cc}]/u.test(user)) {
    throw new SignInError('The Windows user name (USERNAME) is not known here, so no sign-in task was made.');
  }
  const domain = env.USERDOMAIN;
  return domain !== undefined && domain !== '' && !/[\\"\p{Cc}]/u.test(domain) ? `${domain}\\${user}` : user;
}

/**
 * The task: started when this user signs in, as this user with their normal rights (never elevated), only while
 * they are signed in; never stopped for time, idle or battery; a new instance queues behind a running one.
 */
export function taskXml(opts: { user: string; wscript: string; launcher: string; name: string }): string {
  const user = xml(opts.user);
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>Starts Cardea (${xml(opts.name)}) when ${user} signs in. Written by Cardea; holds no secret.</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    `    <LogonTrigger><Enabled>true</Enabled><UserId>${user}</UserId></LogonTrigger>`,
    '  </Triggers>',
    '  <Principals>',
    `    <Principal id="Author"><UserId>${user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>`,
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>Queue</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    `    <Exec><Command>${xml(opts.wscript)}</Command><Arguments>${xml(
      wscriptArgs(opts.launcher)
        .map((a, i) => (i === 2 ? `"${a}"` : a))
        .join(' '),
    )}</Arguments></Exec>`,
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** schtasks reads a task file as UTF-16 with its byte-order mark. */
export function utf16(text: string): Uint8Array {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

/** What the sign-in start of a home looks like now; the same shape as a systemd service's view. */
export interface SignInView {
  kind: SignInKind;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  /** Always false: on Windows Cardea starts when the person signs in, not when the computer starts. */
  starts_at_boot: false;
}

export interface SignInDeps {
  host: SignInHost;
  /** Whether a Cardea service runs on the home now (its run file). */
  running(): boolean;
}

function mustWindows(host: SignInHost): void {
  if (host.platform !== 'win32') throw new SignInError(NOT_WINDOWS);
}

function detail(result: HostResult): string {
  const text = `${result.stderr}\n${result.stdout}`.replace(/\0/g, '').trim().split(/\r?\n/).slice(-2).join(' ');
  return text.slice(0, 300);
}

interface Paths {
  name: string;
  task: string;
  startup: string;
}

function paths(home: string, env: NodeJS.ProcessEnv): Paths {
  const name = signInName(home, env);
  const task = taskLauncherPath(env, name);
  const startup = startupLauncherPath(env, name);
  if (task === undefined || startup === undefined) {
    throw new SignInError(
      "Windows did not say where this user's folders are (LOCALAPPDATA, APPDATA, USERPROFILE), so nothing was written.",
    );
  }
  return { name, task, startup };
}

/** Whether the task's own definition says it is switched on; true when that cannot be read but the task exists. */
function taskEnabled(definition: string): boolean {
  const settings = /<Settings>([\s\S]*?)<\/Settings>/.exec(definition.replace(/\0/g, ''))?.[1] ?? '';
  return !/<Enabled>false<\/Enabled>/.test(settings.replace(/<IdleSettings>[\s\S]*?<\/IdleSettings>/, ''));
}

/** How `home` starts at sign-in on this Windows computer, or null when it does not. */
export async function signInState(home: string, deps: SignInDeps): Promise<SignInView | null> {
  mustWindows(deps.host);
  const { host } = deps;
  const where = paths(home, host.env);
  const { schtasks } = windowsPrograms(host.env);
  const query = await host.run(schtasks, ['/Query', '/TN', where.name, '/XML']);
  if (query.code === 0) {
    const enabled = taskEnabled(query.stdout);
    return { kind: 'taskscheduler', installed: true, enabled, active: deps.running(), starts_at_boot: false };
  }
  if (host.readFile(where.startup) !== undefined) {
    return { kind: 'startup', installed: true, enabled: true, active: deps.running(), starts_at_boot: false };
  }
  return null;
}

export interface SignInLayout {
  node: string;
  cli: string;
  env?: Readonly<Record<string, string>>;
}

/**
 * Makes `home` start when this user signs in: a scheduled task, or the Startup folder when Windows refuses the
 * task. Starts it now unless a Cardea already runs on the home. Never asks for an administrator.
 */
export async function installSignIn(
  home: string,
  layout: SignInLayout,
  deps: SignInDeps,
): Promise<{ service: SignInView; lines: string[] }> {
  mustWindows(deps.host);
  const { host } = deps;
  const where = paths(home, host.env);
  const { schtasks, wscript } = windowsPrograms(host.env);
  const user = windowsUser(host.env);
  const base = {
    home,
    node: layout.node,
    cli: layout.cli,
    name: where.name,
    ...(layout.env ? { env: layout.env } : {}),
  };
  const lines: string[] = [];

  host.writeFile(where.task, launcherScript({ ...base, kind: 'taskscheduler', launcher: where.task }));
  const definition = win32.join(win32.dirname(where.task), `${where.name}.xml`);
  host.writeFile(definition, utf16(taskXml({ user, wscript, launcher: where.task, name: where.name })));
  let created: HostResult;
  try {
    created = await host.run(schtasks, ['/Create', '/TN', where.name, '/XML', definition, '/F']);
  } finally {
    host.remove(definition);
  }

  let kind: SignInKind;
  const running = deps.running();
  if (created.code === 0) {
    kind = 'taskscheduler';
    // A Startup file left by an earlier install would start a second Cardea at sign-in.
    host.remove(where.startup);
    lines.push(`Made the scheduled task ${where.name}: Cardea starts when ${user} signs in to Windows.`);
    if (!running) {
      const started = await host.run(schtasks, ['/Run', '/TN', where.name]);
      if (started.code !== 0) {
        throw new SignInError(
          `The task ${where.name} was made but did not start (schtasks exit ${started.code}): ${detail(started)}`,
        );
      }
      lines.push('Started Cardea in the background.');
    }
  } else {
    kind = 'startup';
    host.remove(where.task);
    const reason = detail(created);
    host.writeFile(where.startup, launcherScript({ ...base, kind: 'startup', launcher: where.startup }));
    lines.push(
      `Windows did not let this user make a scheduled task (schtasks exit ${created.code}${reason ? `: ${reason}` : ''}).`,
      `Put ${where.name}.vbs in your Startup folder instead: Cardea starts when ${user} signs in to Windows.`,
    );
    if (!running) {
      host.launch(wscript, wscriptArgs(where.startup));
      lines.push('Started Cardea in the background.');
    }
  }
  if (running)
    lines.push('Cardea already runs on this home, so it was left running; from the next sign-in Windows starts it.');
  lines.push('Cardea starts when you sign in, not when the computer starts.');
  return { service: { kind, installed: true, enabled: true, active: true, starts_at_boot: false }, lines };
}

/** Removes the task (or Startup file) and launcher of `home`. A running Cardea keeps running until `cardea stop`. */
export async function removeSignIn(home: string, deps: SignInDeps): Promise<{ removed: boolean; kind?: SignInKind }> {
  mustWindows(deps.host);
  const { host } = deps;
  const before = await signInState(home, deps);
  if (before === null) return { removed: false };
  const where = paths(home, host.env);
  if (before.kind === 'taskscheduler') {
    const { schtasks } = windowsPrograms(host.env);
    const deleted = await host.run(schtasks, ['/Delete', '/TN', where.name, '/F']);
    if (deleted.code !== 0) {
      throw new SignInError(
        `Removing the task ${where.name} failed (schtasks exit ${deleted.code}): ${detail(deleted)}`,
      );
    }
  }
  host.remove(where.task);
  host.remove(where.startup);
  return { removed: true, kind: before.kind };
}

/** The operator port of `home`'s launcher: 8752 unless it sets another; undefined when it has none. */
export function signInPort(home: string, host: SignInHost): number | undefined {
  mustWindows(host);
  const where = paths(home, host.env);
  const text = host.readFile(where.task) ?? host.readFile(where.startup);
  if (text === undefined) return undefined;
  return Number(launcherValue(text, 'CARDEA_PORT') ?? 8752);
}
