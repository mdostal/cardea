// PANT-3218: the display of the Meet joiner. Which adapter is tried in which order, what environment its
// programs and Chrome get, and that the service's one display is reused, restarted and stopped. The display
// programs here are stand-in scripts: nothing in this file starts a real X server or opens a window.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { profileOf } from '../../src/adapters/channel/meet-browser/chrome.js';
import { DISPLAY_STEP, meetBrowserDescriptor } from '../../src/adapters/channel/meet-browser/descriptor.js';
import {
  allowlistedEnv,
  checkDisplay,
  chromeEnv,
  createDisplay,
  DESKTOP_ENV,
  DESKTOP_ENV_PREFIX,
  DISPLAY_ADAPTERS,
  DISPLAY_ENV_ALLOWLIST,
  type Display,
  type DisplayHost,
  displayEnv,
  displayOrder,
  hasVulkanDevice,
  holdDisplay,
  NoDisplayError,
} from '../../src/adapters/channel/meet-browser/display.js';
import { MeetBrowserSettingsSchema } from '../../src/adapters/channel/meet-browser/settings.js';
import type { JoinerCheck } from '../../src/meetings/joiner-check.js';
import { testHomeRoot } from '../support/test-home.js';

/** A service environment that has everything leading to the operator's desktop. */
const desktopEnv = (path: string): NodeJS.ProcessEnv => ({
  PATH: path,
  HOME: '/h/someone',
  LANG: 'en_US.UTF-8',
  TZ: 'UTC',
  TMPDIR: process.env.TMPDIR,
  DISPLAY: ':0',
  WAYLAND_DISPLAY: 'wayland-1',
  WAYLAND_SOCKET: '7',
  XAUTHORITY: '/h/someone/.Xauthority',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  PULSE_SERVER: 'unix:/run/user/1000/pulse/native',
  PIPEWIRE_REMOTE: 'pipewire-0',
  PIPEWIRE_RUNTIME_DIR: '/run/user/1000',
  XDG_RUNTIME_DIR: '/run/user/1000',
  XDG_SESSION_TYPE: 'wayland',
  SOME_SECRET_TOKEN: 'not-for-chrome',
});

const host = (over: Partial<DisplayHost> = {}): DisplayHost => ({
  env: desktopEnv('/nowhere'),
  vulkan: true,
  existingOk: false,
  ...over,
});

/** The names of `env` that lead to the desktop. */
const desktopNames = (env: NodeJS.ProcessEnv) =>
  Object.keys(env).filter(
    (name) => (DESKTOP_ENV as readonly string[]).includes(name) || name.startsWith(DESKTOP_ENV_PREFIX),
  );

function script(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A gamescope stand-in: records its environment and arguments, then runs its child on DISPLAY=:42. */
const fakeGamescope = (bin: string) =>
  script(
    bin,
    'gamescope',
    [
      'env > "$0.env"',
      'printf "%s\\n" "$@" > "$0.args"',
      'while [ "$1" != "--" ]; do shift; done',
      'shift',
      'DISPLAY=:42 exec "$@"',
    ].join('\n'),
  );

/** An Xvfb stand-in: records its environment and arguments, makes the display's socket file and waits. */
const fakeXvfb = (bin: string, x11Root: string) =>
  script(
    bin,
    'Xvfb',
    [
      'env > "$0.env"',
      'printf "%s\\n" "$@" > "$0.args"',
      `mkdir -p '${x11Root}/.X11-unix'`,
      `: > '${x11Root}/.X11-unix/X'"\${1#:}"`,
      'exec sleep 600',
    ].join('\n'),
  );

const envOf = (file: string) =>
  Object.fromEntries(
    readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
const until = async (done: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  return done();
};

describe('which display (PANT-3218)', () => {
  it('auto tries gamescope only with a Vulkan device, then Xvfb, then the existing display when allowed', () => {
    const auto = { choice: 'auto' as const, existingOk: false };
    expect(displayOrder(auto, host())).toEqual(['gamescope-headless', 'xvfb']);
    expect(displayOrder(auto, host({ vulkan: false }))).toEqual(['xvfb']);
    expect(displayOrder({ ...auto, existingOk: true }, host({ existingOk: true }))).toEqual([
      'gamescope-headless',
      'xvfb',
      'existing',
    ]);
    // existing_ok without a DISPLAY adds nothing.
    const bare = { PATH: '/nowhere' };
    expect(displayOrder({ ...auto, existingOk: true }, host({ existingOk: true, env: bare }))).toEqual([
      'gamescope-headless',
      'xvfb',
    ]);
  });

  it('auto never chooses the desktop, even with a desktop right there', () => {
    for (const vulkan of [true, false]) {
      for (const existingOk of [true, false]) {
        const order = displayOrder({ choice: 'auto', existingOk }, host({ vulkan, existingOk }));
        expect(order).not.toContain('desktop');
      }
    }
    // Nothing installed, a desktop present: no display, and the reason names what to install.
    const none = checkDisplay({ choice: 'auto', existingOk: false }, host());
    expect(none.ok).toBe(false);
    if (none.ok) return;
    expect(none.fix).toContain('gamescope');
    expect(none.fix).toContain('Xvfb');
    expect(none.fix).toMatch(/apt install xvfb/);
    // Only the operator's explicit choice gives the desktop.
    expect(displayOrder({ choice: 'desktop', existingOk: false }, host())).toEqual(['desktop']);
    expect(checkDisplay({ choice: 'desktop', existingOk: false }, host())).toEqual({ ok: true, adapter: 'desktop' });
    expect(DISPLAY_ADAPTERS.filter((adapter) => !adapter.hidden).map(({ id }) => id)).toEqual(['desktop']);
  });

  it('existing needs display_existing_ok and a DISPLAY, and says how to set it', () => {
    const refused = checkDisplay({ choice: 'existing', existingOk: false }, host());
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.fix).toContain('display_existing_ok');
    expect(checkDisplay({ choice: 'existing', existingOk: true }, host({ existingOk: true }))).toEqual({
      ok: true,
      adapter: 'existing',
    });
    const noDisplay = checkDisplay({ choice: 'existing', existingOk: true }, host({ existingOk: true, env: {} }));
    expect(noDisplay.ok).toBe(false);
  });

  it('names only what is missing for an explicit choice', () => {
    const gamescope = checkDisplay({ choice: 'gamescope-headless', existingOk: false }, host());
    expect(!gamescope.ok && gamescope.fix).toMatch(/gamescope/);
    expect(!gamescope.ok && gamescope.fix).not.toMatch(/Xvfb/);
    const noGpu = checkDisplay({ choice: 'gamescope-headless', existingOk: false }, host({ vulkan: false }));
    expect(!noGpu.ok && noGpu.reason).toMatch(/Vulkan/);
  });

  it('finds a Vulkan device by its render node', () => {
    const dri = join(testHomeRoot(), 'dri');
    mkdirSync(dri);
    expect(hasVulkanDevice(dri)).toBe(false);
    writeFileSync(join(dri, 'renderD128'), '');
    expect(hasVulkanDevice(dri)).toBe(true);
    expect(hasVulkanDevice(join(dri, 'absent'))).toBe(false);
  });

  it('is the joiner setting display, auto by default, with existing_ok off', () => {
    const parsed = MeetBrowserSettingsSchema.parse({});
    expect(parsed.display).toBe('auto');
    expect(parsed.display_existing_ok).toBe(false);
    expect(MeetBrowserSettingsSchema.safeParse({ display: 'headless' }).success).toBe(false);
    expect(MeetBrowserSettingsSchema.parse({ display: 'desktop' }).display).toBe('desktop');
  });
});

describe('the environment of a display and its Chrome (PANT-3218)', () => {
  it('keeps the allowlist and nothing else, and gives Chrome only the display it draws on', () => {
    const parent = desktopEnv('/usr/bin');
    expect(Object.keys(allowlistedEnv(parent)).sort()).toEqual([...DISPLAY_ENV_ALLOWLIST].sort());
    const env = chromeEnv(parent, ':7');
    expect(Object.keys(env).sort()).toEqual([...DISPLAY_ENV_ALLOWLIST, 'DISPLAY'].sort());
    expect(env.DISPLAY).toBe(':7');
    expect(desktopNames(env)).toEqual(['DISPLAY']);
    expect(env.SOME_SECRET_TOKEN).toBeUndefined();
  });

  it("hands a display's X authority on only for the service's own display, chosen as existing or desktop", () => {
    const parent = desktopEnv('/usr/bin');
    for (const hidden of ['gamescope-headless', 'xvfb'] as const) {
      expect(displayEnv(hidden, parent, ':7')).toEqual(chromeEnv(parent, ':7'));
    }
    for (const own of ['existing', 'desktop'] as const) {
      const env = displayEnv(own, parent, ':0');
      expect(env.XAUTHORITY).toBe(parent.XAUTHORITY);
      expect(desktopNames(env).sort()).toEqual(['DISPLAY', 'XAUTHORITY']);
    }
  });

  it('gives an existing display its DISPLAY and nothing else of the desktop', async () => {
    const display = createDisplay({ choice: 'existing', existingOk: true, env: desktopEnv('/nowhere') });
    const running = await display.acquire();
    expect(running).toMatchObject({ adapter: 'existing', display: ':0' });
    expect(running.pid).toBeUndefined();
    expect(running.env.WAYLAND_DISPLAY).toBeUndefined();
    expect(running.env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
    await display.stop();
  });
});

describe('the service display (PANT-3218)', () => {
  it('starts gamescope headless with a clean environment, reuses it, restarts it when it died and stops it', async () => {
    const root = testHomeRoot();
    const bin = join(root, 'bin');
    const gamescope = fakeGamescope(bin);
    const dri = join(root, 'dri');
    mkdirSync(dri);
    writeFileSync(join(dri, 'renderD128'), '');
    const display: Display = createDisplay({
      choice: 'auto',
      existingOk: false,
      env: desktopEnv(`${bin}:/usr/bin:/bin`),
      devDri: dri,
    });
    try {
      const first = await display.acquire();
      expect(first).toMatchObject({ adapter: 'gamescope-headless', display: ':42' });
      expect(first.env.DISPLAY).toBe(':42');
      expect(desktopNames(first.env)).toEqual(['DISPLAY']);
      expect(display.current()).toBe('gamescope-headless');

      // gamescope's own environment: the allowlist and a private XDG_RUNTIME_DIR, nothing of the desktop.
      const seen = envOf(`${gamescope}.env`);
      for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'])
        expect(seen[name], name).toBeUndefined();
      expect(Object.keys(seen).filter((name) => name.startsWith('PIPEWIRE_') || name === 'PULSE_SERVER')).toEqual([]);
      expect(seen.XDG_RUNTIME_DIR).not.toBe('/run/user/1000');
      expect(statSync(seen.XDG_RUNTIME_DIR as string).mode & 0o777).toBe(0o700);
      expect(readFileSync(`${gamescope}.args`, 'utf8').split('\n').slice(0, 7)).toEqual([
        '--backend',
        'headless',
        '-W',
        '1280',
        '-H',
        '800',
        '--',
      ]);

      // Reused while it lives.
      expect((await display.acquire()).pid).toBe(first.pid);
      // Started again after it died.
      process.kill(-(first.pid as number), 'SIGKILL');
      expect(await until(() => display.current() === undefined)).toBe(true);
      const second = await display.acquire();
      expect(second.pid).not.toBe(first.pid);
      expect(second.display).toBe(':42');

      await display.stop();
      expect(await until(() => gone(second.pid as number))).toBe(true);
      expect(existsSync(seen.XDG_RUNTIME_DIR as string)).toBe(false);
      await expect(display.acquire()).rejects.toThrow(/stopped/);
    } finally {
      await display.stop();
    }
  });

  it('uses Xvfb on a free display number where there is no Vulkan device', async () => {
    const root = testHomeRoot();
    const bin = join(root, 'bin');
    const x11Root = join(root, 'x11');
    mkdirSync(join(x11Root, '.X11-unix'), { recursive: true });
    // :99 is taken.
    writeFileSync(join(x11Root, '.X99-lock'), '');
    const xvfb = fakeXvfb(bin, x11Root);
    fakeGamescope(bin);
    const display = createDisplay({
      choice: 'auto',
      existingOk: false,
      env: desktopEnv(`${bin}:/usr/bin:/bin`),
      devDri: join(root, 'no-dri'),
      x11Root,
    });
    try {
      const running = await display.acquire();
      expect(running).toMatchObject({ adapter: 'xvfb', display: ':100' });
      expect(readFileSync(`${xvfb}.args`, 'utf8').trim().split('\n')).toEqual([
        ':100',
        '-screen',
        '0',
        '1280x800x24',
        '-nolisten',
        'tcp',
      ]);
      expect(desktopNames(envOf(`${xvfb}.env`))).toEqual([]);
      expect(existsSync(`${join(bin, 'gamescope')}.args`)).toBe(false);
      await display.stop();
      expect(await until(() => gone(running.pid as number))).toBe(true);
    } finally {
      await display.stop();
    }
  });

  it('never falls back to the desktop: with nothing installed it refuses and starts nothing', async () => {
    const display = createDisplay({
      choice: 'auto',
      existingOk: false,
      env: desktopEnv(join(testHomeRoot(), 'empty')),
    });
    await expect(display.acquire()).rejects.toBeInstanceOf(NoDisplayError);
    expect(display.current()).toBeUndefined();
    await display.stop();
  });

  it('is one display per service, shared by every holder and stopped when the last lets go', async () => {
    const made: string[] = [];
    const stops: string[] = [];
    const fake = (choice: string): Display => ({
      acquire: async () => ({ adapter: 'xvfb', display: ':5', env: { DISPLAY: ':5' } }),
      current: () => 'xvfb',
      check: () => ({ ok: true, adapter: 'xvfb' }),
      stop: async () => {
        stops.push(choice);
      },
    });
    const create = (o: { choice: string }) => {
      made.push(o.choice);
      return fake(o.choice);
    };
    const options = { choice: 'auto' as const, existingOk: false };
    const first = holdDisplay(options, create);
    const second = holdDisplay(options, create);
    expect(made).toEqual(['auto']);
    await first.release();
    await first.release();
    expect(stops).toEqual([]);
    await second.release();
    expect(stops).toEqual(['auto']);
    // A later hold starts a new one.
    const third = holdDisplay(options, create);
    expect(made).toEqual(['auto', 'auto']);
    await third.release();
  });
});

describe('the joiner check proves the display (PANT-3218)', () => {
  const voice: TtsAdapter = {
    id: 'fixture',
    formats: ['wav'],
    maxChars: 100,
    speak: async () => ({ audio: Buffer.alloc(0), format: 'wav' }),
  };

  /** A receptionist with a signed-in profile and Chrome on PATH; the display and its proof are stand-ins. */
  async function checked(
    acquire: () => Promise<{ adapter: 'gamescope-headless' | 'xvfb'; display: string; env: NodeJS.ProcessEnv }>,
    proved: boolean,
  ) {
    const root = testHomeRoot();
    const bin = join(root, 'bin');
    script(bin, 'google-chrome-stable', 'exit 1');
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    const dir = join(root, 'desk');
    mkdirSync(profileOf(dir), { recursive: true });
    // A profile Chrome has been started on: the folder is not empty.
    writeFileSync(join(profileOf(dir), 'First Run'), '');
    const proofs: NodeJS.ProcessEnv[] = [];
    let released = 0;
    const descriptor = meetBrowserDescriptor({
      tts: async () => voice,
      holdDisplay: () => ({
        acquire,
        current: () => undefined,
        check: () => ({ ok: true, adapter: 'xvfb' }),
        release: async () => {
          released++;
        },
      }),
      proveDisplay: async (_binary, env) => {
        proofs.push(env);
        return proved;
      },
    });
    const channel = (await descriptor.create({ id: 'studio', dir } as Parameters<typeof descriptor.create>[0], {})) as {
      check(depth: 'reachable'): Promise<JoinerCheck>;
      dispose(): Promise<void>;
    };
    try {
      return { result: await channel.check('reachable'), proofs };
    } finally {
      await channel.dispose();
      expect(released).toBe(1);
      vi.unstubAllEnvs();
    }
  }

  it('names the display Chrome started on', async () => {
    const { result, proofs } = await checked(
      async () => ({ adapter: 'gamescope-headless', display: ':3', env: { DISPLAY: ':3' } }),
      true,
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.says).toContain('separate display (gamescope-headless)');
    expect(proofs).toEqual([{ DISPLAY: ':3' }]);
  });

  it('says exactly what to install when there is no display, and that Chrome failed when it did', async () => {
    const none = await checked(async () => {
      throw new NoDisplayError('neither gamescope nor Xvfb is installed.', 'Install Xvfb (apt install xvfb).');
    }, true);
    expect(none.result).toEqual({
      ok: false,
      reason: 'Google Meet has no display for Chrome: neither gamescope nor Xvfb is installed.',
      fix: 'Install Xvfb (apt install xvfb).',
    });
    expect(none.proofs).toEqual([]);
    const failed = await checked(async () => ({ adapter: 'xvfb', display: ':99', env: { DISPLAY: ':99' } }), false);
    expect(failed.result.ok).toBe(false);
    expect(!failed.result.ok && failed.result.reason).toContain('Chrome did not start on the display (xvfb)');
  });

  it('is a wizard step of the joiner, with every display and existing gated on display_existing_ok', () => {
    const step = meetBrowserDescriptor().wizardSteps.find((one) => one.id === 'display');
    expect(step).toBe(DISPLAY_STEP);
    expect(DISPLAY_STEP.fields.find((field) => field.name === 'display')?.choices).toEqual([
      'auto',
      'gamescope-headless',
      'xvfb',
      'existing',
      'desktop',
    ]);
    expect(DISPLAY_STEP.check({ display: 'existing' })).toMatch(/display_existing_ok/);
    expect(DISPLAY_STEP.check({ display: 'existing', display_existing_ok: true })).toBeUndefined();
    expect(DISPLAY_STEP.check({ display: 'auto' })).toBeUndefined();
    expect(DISPLAY_STEP.help).toMatch(/never chooses desktop/);
  });
});
