// S1.111: the LiveKit framework stays in five files of the voice runtime and the page assets.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));
const livekitDir = ['adapters', 'voice-runtime', 'livekit'];

/** The application files allowed to import a LiveKit package (the page assets live outside `src`). */
const ALLOWED = ['phone-leg.ts', 'runtime.ts', 'sip-control.ts', 'token.ts', 'worker.ts'].map((file) =>
  [...livekitDir, file].join(sep),
);

const isLiveKit = (specifier: string) => specifier.startsWith('@livekit/') || specifier.startsWith('livekit-');

/** Every file under `srcDir` that names a LiveKit package, relative to `srcDir`. */
function livekitImporters(srcDir: string): string[] {
  const files = new Set<string>();
  for (const file of listSourceFiles(srcDir)) {
    for (const ref of collectModuleReferences(parseFile(file))) {
      if (isLiveKit(ref.specifier)) files.add(relative(srcDir, file));
    }
  }
  return [...files].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('LiveKit boundary', () => {
  it('framework imports are confined', () => {
    const importers = livekitImporters(appSrc);
    expect(importers.every((file) => ALLOWED.includes(file))).toBe(true);
    // The worker is where the agent framework lives; it must be found, or the scan is blind.
    expect(importers).toContain([...livekitDir, 'worker.ts'].join(sep));
    for (const pure of ['bridge.ts', 'supervisor.ts', 'talk-server.ts', 'session.ts', 'link.ts']) {
      expect(importers).not.toContain([...livekitDir, pure].join(sep));
    }

    // The scan sees a planted importer, in any import form.
    for (const planted of [
      "import { voice } from '@livekit/agents';\nexport { voice };\n",
      "export { AccessToken } from 'livekit-server-sdk';\n",
      "export const load = () => import('@livekit/rtc-node');\n",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), 'cardea-livekit-'));
      scratch.push(dir);
      mkdirSync(join(dir, 'core'));
      writeFileSync(join(dir, 'core', 'planted.ts'), planted);
      expect(livekitImporters(dir)).toEqual([join('core', 'planted.ts')]);
    }
  });
});
