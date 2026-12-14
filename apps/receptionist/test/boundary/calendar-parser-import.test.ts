// J3.27, J3.58, J3.66: the calendar parser package (`ical.js`) is imported only under `src/adapters/calendar/`,
// the CalDAV client (`tsdav`) only under `src/adapters/calendar/caldav/`, and both are pinned to an exact
// version in `apps/receptionist/package.json`. A client package of the Google calendar could be imported
// only under `src/adapters/calendar/google/`; that adapter sends its two requests itself and has none.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
const CALENDAR_ADAPTER_PREFIX = ['adapters', 'calendar'].join(sep) + sep;
const PARSER_PACKAGES = new Set(['ical.js', 'node-ical']);

/** The files under `src/` that import one of `packages`. */
function importersOf(packages: ReadonlySet<string>): string[] {
  return listSourceFiles(appSrc).flatMap((file) =>
    collectModuleReferences(parseFile(file))
      .filter(({ specifier }) => packages.has(specifier.split('/')[0] ?? ''))
      .map(() => relative(appSrc, file)),
  );
}

function pinned(name: string): string | undefined {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string> };
  return pkg.dependencies?.[name];
}

/** An exact version: no ^, ~, >, <, * or x. */
const EXACT = /^\d+\.\d+\.\d+$/;

describe('calendar package boundaries (J3.27, J3.58, J3.66)', () => {
  it('parser package stays behind the adapter', () => {
    const importers = importersOf(PARSER_PACKAGES);
    expect(importers.length).toBeGreaterThan(0);
    for (const file of importers) {
      expect(file.startsWith(CALENDAR_ADAPTER_PREFIX), `unexpected importer: ${file}`).toBe(true);
    }
    expect(pinned('ical.js')).toMatch(EXACT);
  });

  it('CalDAV client stays behind the adapter', () => {
    expect(importersOf(new Set(['tsdav']))).toEqual([join('adapters', 'calendar', 'caldav', 'client.ts')]);
    expect(pinned('tsdav')).toMatch(EXACT);
  });

  it('provider client stays behind the adapter', () => {
    const CLIENTS = ['@googleapis', 'googleapis', 'google-auth-library', 'googleapis-common'];
    const own = join('adapters', 'calendar', 'google') + sep;
    expect(importersOf(new Set(CLIENTS)).filter((file) => !file.startsWith(own))).toEqual([]);
    const { dependencies } = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies: Record<string, string> };
    for (const [name, version] of Object.entries(dependencies)) {
      if (CLIENTS.includes(name.split('/')[0] ?? '')) expect(version, name).toMatch(EXACT);
    }
  });
});
