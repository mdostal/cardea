// Installs the shipped character for a receptionist with a 3D model added, as a maker's own character would come.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';

export function installCharacterWithModel(home: HomePath, slug: string, model: Uint8Array, format: 'glb' | 'vrm') {
  const source = mkdtempSync(join(tmpdir(), 'cardea-character-'));
  try {
    cpSync(defaultCharacterDir(), source, { recursive: true });
    writeFileSync(join(source, `head.${format}`), model);
    const yaml = readFileSync(join(source, 'character.yaml'), 'utf8');
    writeFileSync(join(source, 'character.yaml'), `${yaml}models:\n  - format: ${format}\n    path: head.${format}\n`);
    const imported = importCharacterFromFolder(home, slug, source, { adapter: 'character.local', source: 'test' });
    if (!imported.ok) throw new Error(imported.errors.map((error) => error.message).join('; '));
    return imported.character;
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
}
