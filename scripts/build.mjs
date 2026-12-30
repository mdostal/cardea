#!/usr/bin/env node
// `npm run build`: compiles everything (`npm run compile`), unless this is a release that brought its compiled
// program and nobody changed its sources (scripts/prebuilt.mjs, PANT-4303).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isPrebuilt } from './prebuilt.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
if (isPrebuilt(root)) {
  process.stdout.write('This release is compiled already.\n');
} else {
  const done = spawnSync('npm', ['run', '-s', 'compile'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  process.exitCode = done.status ?? 1;
}
