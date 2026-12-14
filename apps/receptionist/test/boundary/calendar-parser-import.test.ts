// J3.27: the calendar parser package (`ical.js`) is imported only under `src/adapters/calendar/`
// and is pinned to an exact version in `apps/receptionist/package.json`.
import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
const CALENDAR_ADAPTER_PREFIX = ['adapters', 'calendar'].join(sep) + sep;
const PARSER_PACKAGES = new Set(['ical.js', 'node-ical']);

describe('calendar parser boundary (J3.27)', () => {
  it('parser package stays behind the adapter', () => {
    const importers: string[] = [];
    for (const file of listSourceFiles(appSrc)) {
      for (const ref of collectModuleReferences(parseFile(file))) {
        const base = ref.specifier.split('/')[0] ?? '';
        if (PARSER_PACKAGES.has(ref.specifier) || PARSER_PACKAGES.has(base)) {
          importers.push(relative(appSrc, file));
        }
      }
    }

    expect(importers.length).toBeGreaterThan(0);
    for (const file of importers) {
      expect(file.startsWith(CALENDAR_ADAPTER_PREFIX), `unexpected importer: ${file}`).toBe(true);
    }

    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string> };
    const version = pkg.dependencies?.['ical.js'];
    expect(version).toBeDefined();
    // Pinned to an exact semver (no ^, ~, >, <, *, x).
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
