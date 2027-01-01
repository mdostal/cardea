// PANT-2914: automated runs never take over the operator's desktop. A test that opens a visible window (a headed
// browser, or anything that looks for a desktop to draw on) runs only when the operator sets
// CARDEA_DESKTOP_TESTS=1; a desktop being present is not permission to use it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { attachCommand, DESKTOP_SAFE_SWITCHES } from '../../src/adapters/channel/meet-browser/attach.js';
import { launchOptions } from '../../src/adapters/channel/meet-browser/chrome.js';
import {
  allowlistedEnv,
  chromeEnv,
  DESKTOP_ENV,
  DESKTOP_ENV_PREFIX,
  DISPLAY_CHOICES,
  displayEnv,
  displayOrder,
} from '../../src/adapters/channel/meet-browser/display.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const meetBrowser = fileURLToPath(new URL('../../src/adapters/channel/meet-browser/', import.meta.url));
const FLAG = 'CARDEA_DESKTOP_TESTS';

/** True when the source can open a visible window and does not check the opt-in flag. */
export function takesOverDesktop(source: string): boolean {
  const looksForDesktop = /process\.env\.(DISPLAY|WAYLAND_DISPLAY)\b/.test(source);
  const headedLaunch = /\b(launch|launchPersistentContext)\(\s*\{[^}]*headless:\s*false/s.test(source);
  const realAttach = /\battachChrome\(/.test(source) && looksForDesktop;
  return (looksForDesktop || headedLaunch || realAttach) && !source.includes(FLAG);
}

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) testFiles(path, out);
    else if (/\.(test|spec)\.(ts|mts|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe('no test takes over the desktop (PANT-2914)', () => {
  it('flags an ungated visible launch and accepts a gated one', () => {
    expect(takesOverDesktop('const d = process.env.DISPLAY; it.skipIf(!d)("x", () => {});')).toBe(true);
    expect(takesOverDesktop('await chromium.launch({ headless: false });')).toBe(true);
    expect(takesOverDesktop('await chromium.launch({ headless: true });')).toBe(false);
    expect(takesOverDesktop(`const on = process.env.${FLAG} === '1' && process.env.DISPLAY;`)).toBe(false);
  });

  it('every test file that can open a window waits for the operator flag', () => {
    const scanned = ['apps', 'packages', 'test'].flatMap((top) => testFiles(join(root, top)));
    expect(scanned.length).toBeGreaterThan(100);
    const offenders = scanned
      .filter((file) => takesOverDesktop(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});

// PANT-3218: the Meet joiner's Chrome draws on Cardea's own separate display. Nothing of the operator's desktop
// reaches it, or the programs that hold the display, by inheritance: not the desktop's DISPLAY, Wayland,
// X authority, session bus, sound server or runtime directory.
describe('the Meet display never inherits the desktop (PANT-3218)', () => {
  const parent: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    HOME: '/h/someone',
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
    TMPDIR: '/var/tmp/x',
    DISPLAY: ':0',
    WAYLAND_DISPLAY: 'wayland-1',
    WAYLAND_SOCKET: '7',
    XAUTHORITY: '/h/someone/.Xauthority',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    PULSE_SERVER: 'unix:/run/user/1000/pulse/native',
    PIPEWIRE_REMOTE: 'pipewire-0',
    XDG_RUNTIME_DIR: '/run/user/1000',
  };
  const desktop = (env: NodeJS.ProcessEnv) =>
    Object.keys(env).filter(
      (name) => (DESKTOP_ENV as readonly string[]).includes(name) || name.startsWith(DESKTOP_ENV_PREFIX),
    );

  it('a display program gets the allowlist only, and Chrome only its own display', () => {
    expect(desktop(allowlistedEnv(parent))).toEqual([]);
    const env = chromeEnv(parent, ':9');
    expect(desktop(env)).toEqual(['DISPLAY']);
    expect(env.DISPLAY).toBe(':9');
    expect(env.DISPLAY).not.toBe(parent.DISPLAY);
    expect(Object.keys(env).sort()).toEqual(['DISPLAY', 'HOME', 'LANG', 'PATH', 'TMPDIR', 'TZ']);
    // A separate display's Chrome never gets the desktop's X authority either.
    for (const hidden of ['gamescope-headless', 'xvfb'] as const) {
      expect(desktop(displayEnv(hidden, parent, ':9'))).toEqual(['DISPLAY']);
    }
  });

  it('auto never takes the desktop, and the service DISPLAY only with display_existing_ok', () => {
    expect(DISPLAY_CHOICES[0]).toBe('auto');
    for (const vulkan of [true, false]) {
      const order = displayOrder({ choice: 'auto', existingOk: false }, { env: parent, vulkan, existingOk: false });
      expect(order).not.toContain('desktop');
      expect(order).not.toContain('existing');
    }
  });

  it('Chrome is muted, keeps its own password store and shows no notification or first-run window', () => {
    expect([...DESKTOP_SAFE_SWITCHES].sort()).toEqual(
      [
        '--disable-notifications',
        '--mute-audio',
        '--no-default-browser-check',
        '--no-first-run',
        '--ozone-platform=x11',
        '--password-store=basic',
      ].sort(),
    );
    const { args } = attachCommand('/desk', { binary: 'google-chrome-stable' });
    for (const flag of DESKTOP_SAFE_SWITCHES) expect(args).toContain(flag);
    // Launch mode never gets a display at all.
    expect(desktop(launchOptions('/desk', 'google-chrome-stable').env)).toEqual([]);
  });

  it('every program the Meet joiner starts is given its environment explicitly', () => {
    const sources = readdirSync(meetBrowser).filter((name) => name.endsWith('.ts'));
    const spawns = sources.flatMap((name) => {
      const source = readFileSync(join(meetBrowser, name), 'utf8');
      return [...source.matchAll(/\bspawn\(([^;]*?)\);/gs)].map((match) => ({ name, call: match[1] as string }));
    });
    expect(spawns.map(({ name }) => name).sort()).toEqual(['attach.ts', 'display.ts']);
    for (const { name, call } of spawns) expect(call, name).toMatch(/\{\s*env\b/);
    // And none of them hands on the service's environment as it is.
    for (const name of sources) {
      const source = readFileSync(join(meetBrowser, name), 'utf8');
      expect(source, name).not.toMatch(/env:\s*process\.env\b/);
      expect(source, name).not.toMatch(/\.\.\.process\.env\b/);
    }
  });
});
