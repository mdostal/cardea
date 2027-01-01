// The display of the Google Meet joiner (PANT-3218): where its Chrome draws. Chrome needs a display, and the
// operator's desktop is never one Cardea takes on its own: a window there takes over the screen. So the
// service starts a separate display of its own once, shares it between every receptionist's Chrome profile,
// starts it again when it died and stops it on shutdown.
//
// `display` is a capability of the meet-browser joiner with one adapter per way of getting a display
// (D16 to D19; planned ones are listed greyed, D90), chosen by the joiner setting `display`:
// - `gamescope-headless`: `gamescope --backend headless`. gamescope only runs a child, so the child is a small
//   shell that writes its DISPLAY to a file and then waits; Chrome starts later on that display. gamescope
//   needs a Vulkan device (/dev/dri/renderD*), so it is tried only where one exists.
// - `xvfb`: `Xvfb :N -screen 0 1280x800x24 -nolisten tcp` on a free N.
// - `existing`: the DISPLAY the service was started with, as on a server image. Only when the setting
//   `display_existing_ok` is true: on a desktop that DISPLAY is the operator's screen.
// - `desktop`: the operator's own desktop, where Chrome's window shows. Only ever an explicit choice, made at
//   the terminal.
// `auto` (the default) tries gamescope-headless where there is a Vulkan device, then xvfb, then `existing`
// when that is allowed; never `desktop`.
//
// Nothing on a display reaches the operator's desktop by inheritance. Every program here, and every Chrome
// started on a display, gets an environment built from an allowlist (PATH, HOME, LANG, TZ, TMPDIR) plus the
// display's DISPLAY: no WAYLAND_DISPLAY, XAUTHORITY, D-Bus session, PulseAudio or PipeWire address, and not
// the operator's XDG_RUNTIME_DIR. gamescope gets a private XDG_RUNTIME_DIR (mode 0700) for its own sockets:
// with a clean environment it needs one, and it then cannot reach the desktop's PipeWire either.
import { type ChildProcess, spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { signalTree, TREE_SPAWN, type TreeSignal } from '../../../process/tree.js';

export const DISPLAY_ADAPTER_IDS = ['gamescope-headless', 'xvfb', 'existing', 'desktop'] as const;
export type DisplayAdapterId = (typeof DISPLAY_ADAPTER_IDS)[number];
export const DISPLAY_CHOICES = ['auto', ...DISPLAY_ADAPTER_IDS] as const;
export type DisplayChoice = (typeof DISPLAY_CHOICES)[number];

export const DISPLAY_WIDTH = 1280;
export const DISPLAY_HEIGHT = 800;

/** The only variables a display program or a display's Chrome takes from the service environment. */
export const DISPLAY_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'TZ', 'TMPDIR'] as const;

/** Variables that lead to the operator's desktop, its sound or its session bus. None is ever passed on. */
export const DESKTOP_ENV = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'WAYLAND_SOCKET',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
  'PULSE_SERVER',
  'XDG_RUNTIME_DIR',
] as const;
/** PipeWire's variables are a family: every one starting with this is a desktop variable too. */
export const DESKTOP_ENV_PREFIX = 'PIPEWIRE_';

type Env = NodeJS.ProcessEnv;

/** The allowlisted variables of `parent`, and nothing else. */
export function allowlistedEnv(parent: Env): Env {
  const env: Env = {};
  for (const name of DISPLAY_ENV_ALLOWLIST) if (parent[name] !== undefined) env[name] = parent[name];
  return env;
}

/** The whole environment of a Chrome on `display`: the allowlist and that DISPLAY. */
export function chromeEnv(parent: Env, display: string): Env {
  return { ...allowlistedEnv(parent), DISPLAY: display };
}

/**
 * The environment of a Chrome on a display of `adapter`. A separate display gets `chromeEnv` and nothing more.
 * `existing` and `desktop` are the service's own DISPLAY by choice, so they also get that display's own
 * XAUTHORITY: without its key an X server that asks for one (an Xwayland desktop does) turns Chrome away.
 */
export function displayEnv(adapter: DisplayAdapterId, parent: Env, display: string): Env {
  const env = chromeEnv(parent, display);
  const ownDisplay = adapter === 'existing' || adapter === 'desktop';
  return ownDisplay && parent.XAUTHORITY ? { ...env, XAUTHORITY: parent.XAUTHORITY } : env;
}

/** The program `name` on `env`'s PATH (absolute directories only), or undefined. */
export function onPath(name: string, env: Env): string | undefined {
  for (const directory of env.PATH?.split(delimiter) ?? []) {
    if (!directory.startsWith('/')) continue;
    const file = join(directory, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Next.
    }
  }
}

/** True when the host has a GPU render node (/dev/dri/renderD128 and up), which gamescope's Vulkan needs. */
export function hasVulkanDevice(devDri = '/dev/dri'): boolean {
  for (let minor = 128; minor < 192; minor++) if (existsSync(join(devDri, `renderD${minor}`))) return true;
  return false;
}

/** What install advice says, in fixed words. */
export const INSTALL_GAMESCOPE =
  'Install gamescope (Arch: sudo pacman -S gamescope; Debian or Ubuntu: sudo apt install gamescope; Fedora: sudo dnf install gamescope).';
export const INSTALL_XVFB =
  'Install Xvfb (Arch: sudo pacman -S xorg-server-xvfb; Debian or Ubuntu: sudo apt install xvfb; Fedora: sudo dnf install xorg-x11-server-Xvfb).';

/** The host a display is chosen on. */
export interface DisplayHost {
  env: Env;
  /** A Vulkan device exists (`hasVulkanDevice`). */
  vulkan: boolean;
  /** The setting `display_existing_ok`. */
  existingOk: boolean;
}

/** One way of getting a display: the descriptor of a `display` adapter of the meet-browser joiner. */
export interface DisplayAdapterDescriptor {
  id: DisplayAdapterId;
  title: string;
  summary: string;
  /** False only for `desktop`, whose window shows on the operator's screen. */
  hidden: boolean;
  /** The program it starts, looked for on PATH. */
  program?: string;
  /** What to install when the program is missing. */
  install?: string;
  /** Why it cannot run on `host`, or undefined when it can. Fixed words. */
  unusable(host: DisplayHost): string | undefined;
}

export const DISPLAY_ADAPTERS: readonly DisplayAdapterDescriptor[] = Object.freeze([
  {
    id: 'gamescope-headless',
    title: 'Separate display (gamescope)',
    summary: "gamescope's headless backend: a private display that nothing shows. Needs a Vulkan device.",
    hidden: true,
    program: 'gamescope',
    install: INSTALL_GAMESCOPE,
    unusable: ({ env, vulkan }) =>
      !vulkan
        ? 'this machine has no Vulkan device (/dev/dri/renderD*), which gamescope needs.'
        : onPath('gamescope', env) === undefined
          ? 'gamescope is not installed.'
          : undefined,
  },
  {
    id: 'xvfb',
    title: 'Separate display (Xvfb)',
    summary: 'A virtual X server in memory that nothing shows. Works on any machine, servers included.',
    hidden: true,
    program: 'Xvfb',
    install: INSTALL_XVFB,
    unusable: ({ env }) => (onPath('Xvfb', env) === undefined ? 'Xvfb is not installed.' : undefined),
  },
  {
    id: 'existing',
    title: "The service's own display",
    summary: 'The DISPLAY the service was started with, as on a server image. Only with display_existing_ok.',
    hidden: true,
    unusable: ({ env, existingOk }) =>
      !existingOk
        ? 'display is existing, but display_existing_ok is not true.'
        : env.DISPLAY
          ? undefined
          : 'display is existing, but the service has no DISPLAY.',
  },
  {
    id: 'desktop',
    title: 'Your desktop (a visible window)',
    summary: "Chrome opens a window on the operator's own screen. Only as an explicit choice made at the terminal.",
    hidden: false,
    unusable: ({ env }) => (env.DISPLAY ? undefined : 'display is desktop, but the service has no DISPLAY.'),
  },
]);

/** Display adapters that are planned and not built yet (D90): listed greyed with a ticket, never chosen. */
export const PLANNED_DISPLAY_ADAPTERS: readonly { id: string; title: string; ticket: string }[] = Object.freeze([]);

export const displayAdapter = (id: DisplayAdapterId) =>
  DISPLAY_ADAPTERS.find((adapter) => adapter.id === id) as DisplayAdapterDescriptor;

export interface DisplayPolicy {
  choice: DisplayChoice;
  /** The setting `display_existing_ok`: the DISPLAY the service has may be used. */
  existingOk: boolean;
}

/** The adapters `policy` allows on `host`, in the order they are tried. `auto` never yields `desktop`. */
export function displayOrder({ choice }: DisplayPolicy, host: DisplayHost): DisplayAdapterId[] {
  if (choice !== 'auto') return [choice];
  return [
    ...(host.vulkan ? (['gamescope-headless'] as const) : []),
    'xvfb',
    ...(host.existingOk && host.env.DISPLAY ? (['existing'] as const) : []),
  ];
}

/** The adapters of `displayOrder` that can run on `host`. */
export function usableDisplays(policy: DisplayPolicy, host: DisplayHost): DisplayAdapterId[] {
  return displayOrder(policy, host).filter((id) => displayAdapter(id).unusable(host) === undefined);
}

export type DisplayCheck = { ok: true; adapter: DisplayAdapterId } | { ok: false; reason: string; fix: string };

/** The first adapter that can run under `policy`, or why none can and what to install or set. */
export function checkDisplay(policy: DisplayPolicy, host: DisplayHost): DisplayCheck {
  const [adapter] = usableDisplays(policy, host);
  if (adapter !== undefined) return { ok: true, adapter };
  const tried = displayOrder(policy, host).map(displayAdapter);
  const reason = tried.map((one) => one.unusable(host)).join(' ');
  if (policy.choice === 'existing' && !host.existingOk) {
    return {
      ok: false,
      reason,
      fix: 'On a server whose service has a display of its own, set display_existing_ok to true; otherwise set display to auto.',
    };
  }
  const installs = tried.flatMap((one) => (one.install === undefined ? [] : [one.install]));
  const fix =
    installs.length > 0
      ? `${installs.join(' Or: ')} Then run cardea doctor again.`
      : `Set display to auto. ${INSTALL_XVFB} Then run cardea doctor again.`;
  return { ok: false, reason, fix };
}

/** Thrown when no adapter could start a display. Its message names what to install or set. */
export class NoDisplayError extends Error {
  constructor(
    readonly reason: string,
    readonly fix: string,
  ) {
    super(`no display for the Meet Chrome: ${reason} ${fix}`);
    this.name = 'NoDisplayError';
  }
}

/** A running display, ready for Chrome. */
export interface RunningDisplay {
  readonly adapter: DisplayAdapterId;
  /** The X display, such as `:3`. */
  readonly display: string;
  /** The whole environment to start Chrome with (`chromeEnv`). */
  readonly env: Env;
  /** The process that holds the display; absent for `existing` and `desktop`. */
  readonly pid?: number;
}

export interface DisplayOptions extends DisplayPolicy {
  /** The service environment. Default: process.env. */
  env?: Env;
  /** How long a display may take to start. Default 20 s. */
  startMs?: number;
  /** Test seams: where X keeps its sockets and locks (default `/tmp`), and the GPU nodes (`/dev/dri`). */
  x11Root?: string;
  devDri?: string;
}

/** The display Chrome draws on. */
export interface Display {
  /** The display, started at the first call, reused while it lives and started again after it died. */
  acquire(): Promise<RunningDisplay>;
  /** The adapter of the running display, if one runs. */
  current(): DisplayAdapterId | undefined;
  /** The first adapter that can run here, or why none can. Starts nothing. */
  check(): DisplayCheck;
  /** Stops the display and the programs on it. Later calls to `acquire` fail. */
  stop(): Promise<void>;
}

const STOP_MS = 3_000;
const POLL_MS = 50;
/** The gamescope child: write DISPLAY to the file named by $1, then wait until the display stops. */
const REPORT_DISPLAY = 'printf "%s\\n" "$DISPLAY" > "$1.part" && mv -f "$1.part" "$1" && while :; do sleep 3600; done';
const FIRST_XVFB = 99;
const XVFB_TRIES = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** Signals the child's whole tree (it was started detached); a tree already gone is fine. */
function signalGroup(child: ChildProcess, signal: TreeSignal): void {
  if (child.pid === undefined) return;
  try {
    signalTree(child.pid, signal);
  } catch {
    // Gone.
  }
}

function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (!alive(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!alive(child)), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

interface Running {
  adapter: DisplayAdapterId;
  display: string;
  child?: ChildProcess;
  /** The private directory of a started display: its display file and its XDG_RUNTIME_DIR. */
  state?: string;
}

/** Starts `program` in a process group of its own, with exactly `env` and no terminal. */
function startProgram(program: string, args: string[], env: Env): ChildProcess {
  const child = spawn(program, args, { env, stdio: 'ignore', ...TREE_SPAWN });
  child.on('error', () => {});
  return child;
}

async function startGamescope(program: string, env: Env, startMs: number): Promise<Running> {
  // A private directory, mode 0700, under the service's TMPDIR: short enough for gamescope's sockets.
  const state = mkdtempSync(join(tmpdir(), 'cardea-display-'));
  const runtime = join(state, 'run');
  mkdirSync(runtime, { mode: 0o700 });
  const file = join(state, 'display');
  const child = startProgram(
    program,
    [
      '--backend',
      'headless',
      '-W',
      String(DISPLAY_WIDTH),
      '-H',
      String(DISPLAY_HEIGHT),
      '--',
      '/bin/sh',
      '-c',
      REPORT_DISPLAY,
      'cardea-display',
      file,
    ],
    { ...allowlistedEnv(env), XDG_RUNTIME_DIR: runtime },
  );
  const until = Date.now() + startMs;
  while (Date.now() < until && alive(child)) {
    const display = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    if (/^:\d+$/.test(display)) return { adapter: 'gamescope-headless', display, child, state };
    await sleep(POLL_MS);
  }
  signalGroup(child, 'SIGKILL');
  rmSync(state, { recursive: true, force: true });
  throw new Error('gamescope did not report a display');
}

function freeDisplay(from: number, x11Root: string): number {
  for (let n = from; n < from + 100; n++) {
    if (!existsSync(join(x11Root, `.X${n}-lock`)) && !existsSync(join(x11Root, '.X11-unix', `X${n}`))) return n;
  }
  throw new Error('no free X display number');
}

async function startXvfb(program: string, env: Env, startMs: number, x11Root: string): Promise<Running> {
  let from = FIRST_XVFB;
  for (let attempt = 0; attempt < XVFB_TRIES; attempt++) {
    const n = freeDisplay(from, x11Root);
    const child = startProgram(
      program,
      [`:${n}`, '-screen', '0', `${DISPLAY_WIDTH}x${DISPLAY_HEIGHT}x24`, '-nolisten', 'tcp'],
      allowlistedEnv(env),
    );
    const socket = join(x11Root, '.X11-unix', `X${n}`);
    const until = Date.now() + startMs;
    while (Date.now() < until && alive(child) && !existsSync(socket)) await sleep(POLL_MS);
    if (alive(child) && existsSync(socket)) return { adapter: 'xvfb', display: `:${n}`, child };
    signalGroup(child, 'SIGKILL');
    // Another X server took that number between the look and the start: try the next one.
    from = n + 1;
  }
  throw new Error('Xvfb did not start');
}

/** A display under `options`. Nothing starts until the first `acquire`. */
export function createDisplay(options: DisplayOptions): Display {
  const env = options.env ?? process.env;
  const startMs = options.startMs ?? 20_000;
  const x11Root = options.x11Root ?? '/tmp';
  const policy: DisplayPolicy = { choice: options.choice, existingOk: options.existingOk };
  const host = (): DisplayHost => ({ env, vulkan: hasVulkanDevice(options.devDri), existingOk: options.existingOk });
  let running: Running | undefined;
  let starting: Promise<Running> | undefined;
  let stopped = false;
  // A service that exits without stopping its display still takes the display down with it.
  const onExit = () => {
    if (running?.child) signalGroup(running.child, 'SIGKILL');
  };
  const live = (r: Running | undefined): boolean => r !== undefined && (r.child === undefined || alive(r.child));

  const view = (r: Running): RunningDisplay => ({
    adapter: r.adapter,
    display: r.display,
    env: displayEnv(r.adapter, env, r.display),
    ...(r.child?.pid === undefined ? {} : { pid: r.child.pid }),
  });

  async function start(): Promise<Running> {
    const here = host();
    const check = checkDisplay(policy, here);
    if (!check.ok) throw new NoDisplayError(check.reason, check.fix);
    const failed: string[] = [];
    for (const adapter of usableDisplays(policy, here)) {
      try {
        if (adapter === 'existing' || adapter === 'desktop') return { adapter, display: env.DISPLAY as string };
        const program = onPath(displayAdapter(adapter).program as string, env) as string;
        return adapter === 'xvfb'
          ? await startXvfb(program, env, startMs, x11Root)
          : await startGamescope(program, env, startMs);
      } catch {
        failed.push(adapter);
      }
    }
    throw new NoDisplayError(
      `${failed.join(' and ')} could not start a display.`,
      'Check that the program runs on this machine, or choose another display.',
    );
  }

  return {
    async acquire() {
      if (stopped) throw new Error('the display is stopped');
      if (running !== undefined && live(running)) return view(running);
      // A display that died: its private directory goes with it, and a new one starts.
      if (running?.state) rmSync(running.state, { recursive: true, force: true });
      running = undefined;
      starting ??= start().finally(() => {
        starting = undefined;
      });
      const started = await starting;
      if (stopped) {
        if (started.child) signalGroup(started.child, 'SIGKILL');
        if (started.state) rmSync(started.state, { recursive: true, force: true });
        throw new Error('the display is stopped');
      }
      if (running !== started) {
        running = started;
        if (started.child) {
          process.removeListener('exit', onExit);
          process.once('exit', onExit);
        }
      }
      return view(started);
    },
    current: () => (running !== undefined && live(running) ? running.adapter : undefined),
    check: () => checkDisplay(policy, host()),
    async stop() {
      stopped = true;
      await starting?.catch(() => undefined);
      const last = running;
      running = undefined;
      process.removeListener('exit', onExit);
      if (last?.child) {
        signalGroup(last.child, 'SIGTERM');
        await exited(last.child, STOP_MS);
        // The group may hold more than the display program (gamescope's Xwayland and its child).
        signalGroup(last.child, 'SIGKILL');
      }
      if (last?.state) rmSync(last.state, { recursive: true, force: true });
    },
  };
}

/** A hold on the service's display: every receptionist's joiner holds the one display it shares. */
export interface DisplayHold extends Omit<Display, 'stop'> {
  /** Lets go; the display stops when its last hold lets go. */
  release(): Promise<void>;
}

const shared = new Map<string, { display: Display; holds: number }>();

/**
 * The one display of this service for `options`, shared by every receptionist whose joiner has the same
 * display settings (with the defaults, every receptionist). Started at the first join that needs it.
 */
export function holdDisplay(
  options: DisplayOptions,
  create: (o: DisplayOptions) => Display = createDisplay,
): DisplayHold {
  const key = `${options.choice}|${options.existingOk}`;
  let entry = shared.get(key);
  if (entry === undefined) {
    entry = { display: create(options), holds: 0 };
    shared.set(key, entry);
  }
  entry.holds++;
  const held = entry;
  let released = false;
  return {
    acquire: () => held.display.acquire(),
    current: () => held.display.current(),
    check: () => held.display.check(),
    async release() {
      if (released) return;
      released = true;
      held.holds--;
      if (held.holds > 0) return;
      if (shared.get(key) === held) shared.delete(key);
      await held.display.stop();
    },
  };
}
