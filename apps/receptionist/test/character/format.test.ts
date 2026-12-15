// S9.01: Given a folder with only `character.yaml` and an idle image,
// When it is validated, Then it passes and lists the states that will fall back to idle.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHARACTER_DEFAULT_BACKGROUND,
  OPTIONAL_CHARACTER_STATES,
  resolveBackground,
  resolveStateImage,
  validateCharacterFolder,
} from '../../src/character/format.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';

/** Minimal valid 1x1 PNG (67 bytes). */
const MINIMAL_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const dirs: string[] = [];
function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cardea-char-format-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe('S9.01 character format validation and fallbacks', () => {
  it('passes with only character.yaml and an idle image and lists all optional states as fallbacks', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'idle.png'), MINIMAL_PNG);
    writeFileSync(
      join(dir, 'character.yaml'),
      ['format_version: 1', 'name: Minimal Receptionist', 'states:', '  idle: idle.png', ''].join('\n'),
    );

    const result = validateCharacterFolder(dir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.name).toBe('Minimal Receptionist');
    expect(result.fallbacks).toEqual([...OPTIONAL_CHARACTER_STATES]);
    expect(result.defaultBackground).toBe(CHARACTER_DEFAULT_BACKGROUND);
    expect(resolveStateImage(result.manifest, 'speaking')).toBe('idle.png');
    expect(resolveBackground(result.manifest)).toBe(CHARACTER_DEFAULT_BACKGROUND);
  });

  it('copies on import so later edits to the source folder do nothing until imported again', () => {
    const src = makeTempDir();
    const home = makeTempDir() as HomePath;
    mkdirSync(join(home, 'receptionists'), { recursive: true });
    writeFileSync(join(src, 'idle.png'), MINIMAL_PNG);
    writeFileSync(
      join(src, 'character.yaml'),
      ['format_version: 1', 'name: Original Name', 'states:', '  idle: idle.png', ''].join('\n'),
    );

    const imported = importCharacterFromFolder(home, 'front-desk', src, {
      adapter: 'character.local',
      source: src,
    });
    expect(imported.ok).toBe(true);

    // Mutate the source folder after import
    writeFileSync(
      join(src, 'character.yaml'),
      ['format_version: 1', 'name: Changed Later', 'states:', '  idle: idle.png', ''].join('\n'),
    );

    const installed = readInstalledCharacter(home, 'front-desk');
    expect(installed?.manifest.name).toBe('Original Name');
  });
});
