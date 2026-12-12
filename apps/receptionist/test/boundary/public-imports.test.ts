import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** The modules the public listener is built from: `src/public/` and any `src/http/public*` file. */
function publicFiles(src: string): string[] {
  const files: string[] = [];
  const publicDir = join(src, 'public');
  if (existsSync(publicDir)) files.push(...listSourceFiles(publicDir));
  const httpDir = join(src, 'http');
  if (existsSync(httpDir)) {
    files.push(
      ...listSourceFiles(httpDir).filter((f) => (relative(httpDir, f).split(sep)[0] ?? '').startsWith('public')),
    );
  }
  return files;
}

/** Imports from the public listener into the operator-only event model (ui-event-model). */
function publicEventImports(src: string): string[] {
  const eventsDir = join(src, 'events');
  const findings: string[] = [];
  for (const file of publicFiles(src)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      const spec = ref.specifier;
      const target = spec.startsWith('.') ? resolve(dirname(file), spec) : spec;
      const rel = relative(eventsDir, target);
      if (
        rel === '' ||
        (!rel.startsWith('..') && !rel.startsWith(sep) && spec.startsWith('.')) ||
        /(^|\/)src\/events(\/|$)/.test(spec)
      ) {
        findings.push(`${relative(src, file)}:${ref.line} ${spec}`);
      }
    }
  }
  return findings;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function planted(path: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-public-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(join(src, 'events'), { recursive: true });
  mkdirSync(dirname(join(src, path)), { recursive: true });
  writeFileSync(join(src, 'events', 'index.ts'), 'export const x = 1;\n');
  writeFileSync(join(src, path), contents);
  return src;
}

describe('public listener imports', () => {
  it('public module imports nothing from the event model', () => {
    expect(publicEventImports(appSrc)).toEqual([]);
  });

  it.each([
    ['public/mount.ts', "import { createEventBus } from '../events/index.js';\n"],
    ['public/routes/hook.ts', "export * from '../../events/bus.js';\n"],
    ['http/public.ts', "import type { ConversationEvent } from '../events/types.js';\n"],
    ['public/lazy.ts', "export const load = () => import('../events/journal.js');\n"],
  ])('rejects a planted import of src/events in %s', (path, contents) => {
    expect(publicEventImports(planted(path, contents))).toHaveLength(1);
  });

  it('accepts a public module that imports elsewhere', () => {
    const src = planted('public/mount.ts', "import { parseRouteId } from './route-id.js';\nimport { z } from 'zod';\n");
    expect(publicEventImports(src)).toEqual([]);
  });
});
