// Builds the app with the real vite config into a scratch directory (under TMPDIR, which the shared
// setup points at a scratch directory) and returns the directory. For tests that read `dist`.
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export const UI_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export async function buildApp(): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), 'operator-ui-dist-'));
  // Vitest sets NODE_ENV=test, which would give React's development bundle; build as `npm run build` does.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root: UI_ROOT,
      configFile: join(UI_ROOT, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
  return outDir;
}

/** Every file under `dir`, as paths relative to it with `/` separators. */
export function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name), base)
      : [relative(base, join(dir, entry.name)).split('\\').join('/')],
  );
}
