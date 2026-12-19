// PANT-2914: automated runs never take over the operator's desktop. A test that opens a visible window (a headed
// browser, or anything that looks for a desktop to draw on) runs only when the operator sets
// CARDEA_DESKTOP_TESTS=1; a desktop being present is not permission to use it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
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
