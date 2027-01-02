// Compiled core of @mdostal/updater at c17cff742b24bf488beffd488db60232d1ee5810.
// Only the release builder needs access. Pin both runtime files including the relative import.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function stageUpdater(work, core) {
  if (!core) throw new Error('Set CARDEA_UPDATER_CORE to the built updater dist/src/core directory');
  const dest = join(work, 'apps/receptionist/src/update/shared-updater');
  mkdirSync(dest, { recursive: true });
  for (const [name, digest] of Object.entries({
    'index.js': '689c0186fa0d1c0ce7b9d212337fcd20c195543086fbb140bdae112b784176a9',
    'settings.js': 'd9a064a19d03941376fdf0ad2d9695059e70c66ba92ab73b3cfea856c02db9b9',
  })) {
    const bytes = readFileSync(join(core, name));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Unexpected updater build');
    writeFileSync(join(dest, name), bytes, { flag: 'wx' });
  }
  writeFileSync(join(dest, 'runtime.js'), "export * as core from './index.js';\n");
}
