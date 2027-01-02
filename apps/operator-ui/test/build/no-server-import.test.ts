// @vitest-environment node
// The UI bundle is built from `src` only and must not load anything from `apps/receptionist` but the
// files named below, which import nothing: the live face's and the one that names the project. The
// server's event types reach the UI's tests as a type-only import (`test/support/recorded.ts`).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../src', import.meta.url));
const support = fileURLToPath(new URL('../support', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** Every `import`/`export ... from`/`import()` specifier, with whether it is type-only. */
function imports(text: string): { spec: string; typeOnly: boolean }[] {
  const found: { spec: string; typeOnly: boolean }[] = [];
  for (const match of text.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
    found.push({ spec: match[3] ?? '', typeOnly: Boolean(match[2]) });
  }
  for (const match of text.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g))
    found.push({ spec: match[1] ?? '', typeOnly: false });
  for (const match of text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g))
    found.push({ spec: match[1] ?? '', typeOnly: false });
  return found;
}

/**
 * The exceptions (PANT-3421): the live face's driver, voice reading and control names, the 2D face drawn from
 * layers (PANT-3430), and the names of a body's moving parts (`rig`, PANT-4483), so a face moves the same in the app as
 * on the meeting camera. They are arithmetic and names for a page: the test below holds them to importing nothing.
 */
const FACE = fileURLToPath(new URL('../../../receptionist/src/character/live-face', import.meta.url));
/** Where this project is published: names and two functions over them, shown by the demo's banner. */
const PROJECT = fileURLToPath(new URL('../../../receptionist/src/project', import.meta.url));
const SHARED_WITH_PAGES = [
  ...['driver', 'voice', 'controls', 'layered', 'rig'].map((name) => join(FACE, name)),
  PROJECT,
];

const isServer = (file: string, spec: string) =>
  spec.startsWith('@cardea/receptionist') ||
  (spec.startsWith('.') && resolve(dirname(file), spec).includes(`${join('apps', 'receptionist')}`));

describe('UI bundle boundary', () => {
  it('types only', () => {
    // `src` never reaches outside itself, so nothing from the server can be bundled.
    const leaks: string[] = [];
    const sources = files(src).filter((file) => /\.(ts|tsx)$/.test(file));
    expect(sources.length).toBeGreaterThan(10);
    for (const file of sources) {
      for (const { spec } of imports(readFileSync(file, 'utf8'))) {
        if (spec.startsWith('.') && SHARED_WITH_PAGES.includes(resolve(dirname(file), spec))) continue;
        const outside = spec.startsWith('.') && relative(src, resolve(dirname(file), spec)).startsWith('..');
        if (outside || isServer(file, spec)) leaks.push(`${relative(src, file)}: ${spec}`);
      }
    }
    expect(leaks).toEqual([]);
    for (const shared of SHARED_WITH_PAGES) expect(imports(readFileSync(`${shared}.ts`, 'utf8')), shared).toEqual([]);

    // The test bridge imports the server's code as types only (fixture JSON is data, not code).
    const bridge = join(support, 'recorded.ts');
    const server = imports(readFileSync(bridge, 'utf8')).filter(({ spec }) => isServer(bridge, spec));
    expect(server.length).toBeGreaterThan(0);
    const code = server.filter(({ spec, typeOnly }) => !typeOnly && !spec.endsWith('.json'));
    expect(code).toEqual([]);
  });
});
