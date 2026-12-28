// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const script = here('../scripts/tokens.mjs');
const source = here('../../../.pHive/brand/tokens.json');
const checkedIn = here('../src/styles/tokens.css');

function generate(): string {
  const out = join(mkdtempSync(join(tmpdir(), 'tokens-')), 'tokens.css');
  execFileSync(process.execPath, [script, source, out]);
  return readFileSync(out, 'utf8');
}

/** The custom properties declared directly in a `:root` block. */
function declared(block: string): Map<string, string> {
  return new Map([...block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1] ?? '', m[2] ?? '']));
}

describe('UI.21 design tokens', () => {
  it('tokens.css is generated, complete and deterministic', () => {
    const first = generate();
    const second = generate();
    expect(second).toBe(first);
    expect(readFileSync(checkedIn, 'utf8'), 'run `npm run tokens -w @cardea/operator-ui`').toBe(first);

    const tokens = JSON.parse(readFileSync(source, 'utf8'));
    const [light = '', dark = ''] = first.split('@media (prefers-color-scheme: dark)');
    const lightVars = declared(light);
    const darkVars = declared(dark);

    for (const mode of ['light', 'dark'] as const) {
      const vars = mode === 'light' ? lightVars : darkVars;
      for (const role of Object.keys(tokens.color[mode])) {
        const value = vars.get(`--color-${role}`);
        expect(value, `${mode} --color-${role}`).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
    expect(Object.keys(tokens.color.dark).sort()).toEqual(Object.keys(tokens.color.light).sort());

    for (const key of Object.keys(tokens.spacing)) expect(lightVars.has(`--space-${key}`), key).toBe(true);
    for (const key of Object.keys(tokens.motion)) expect(lightVars.has(`--motion-${key}`), key).toBe(true);
    for (const key of Object.keys(tokens['border-radius'])) expect(lightVars.has(`--radius-${key}`), key).toBe(true);
    for (const key of Object.keys(tokens.typography)) {
      const name = key
        .replace(/^font-/, '--font-')
        .replace(/^scale-/, '--scale-')
        .replace(/^role-/, '--role-')
        .replace(/^weight-/, '--weight-')
        .replace(/^line-height-/, '--lh-');
      expect(lightVars.has(name), name).toBe(true);
    }
    expect(lightVars.get('--touch')).toBe(tokens.size['touch-target-min'].value);
    expect(first).not.toMatch(/\{[\w.-]+\}/); // every reference resolved

    // Every variable the base classes use is defined.
    const base = readFileSync(here('../src/styles/base.css'), 'utf8');
    for (const [, name] of base.matchAll(/var\((--[\w-]+)\)/g)) expect(lightVars.has(name ?? ''), name).toBe(true);
  });
});
