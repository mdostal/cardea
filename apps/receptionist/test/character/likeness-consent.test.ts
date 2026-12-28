// Licence and likeness consent in the character format (PANT-2894):
// a real person's likeness without consent_ref, or a licence without live-agent use, is refused
// when placed on a receptionist; the default Doorway character still passes.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { defaultCharacterDir } from '../../src/character/default.js';
import { placementRefusals, validateCharacterFolder } from '../../src/character/format.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { characterShowOperation } from '../../src/operations/ops/character.js';
import type { Slug } from '../../src/store/slug.js';

// Minimal valid 1x1 PNG buffer (67 bytes).
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function characterFolder(sheet: Record<string, unknown>): string {
  const folder = makeTempDir('cardea-likeness-');
  writeFileSync(join(folder, 'idle.png'), TINY_PNG);
  writeFileSync(
    join(folder, 'character.yaml'),
    stringify({
      format_version: 1,
      name: 'Likeness',
      sheet: { age: 'adult', ai_labeled: true, ...sheet },
      states: { idle: 'idle.png' },
    }),
  );
  return folder;
}

function makeHome(): HomePath {
  const home = makeTempDir('cardea-home-') as HomePath;
  mkdirSync(join(home, 'receptionists'), { recursive: true });
  return home;
}

describe('PANT-2894 licence and likeness consent', () => {
  it('accepts licence and likeness in the sheet', () => {
    const result = validateCharacterFolder(
      characterFolder({
        licence: { holder: 'Example Studio', live_agent_use: true },
        likeness: { real_person: true, consent_ref: 'consent-2026-12-16' },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.sheet?.licence).toEqual({ holder: 'Example Studio', live_agent_use: true });
    expect(result.manifest.sheet?.likeness).toEqual({ real_person: true, consent_ref: 'consent-2026-12-16' });
    expect(placementRefusals(result.manifest)).toEqual([]);
  });

  it('refuses malformed licence and likeness fields', () => {
    for (const sheet of [
      { licence: { holder: '', live_agent_use: true } },
      { licence: { holder: 'Example Studio' } },
      { licence: { holder: 'Example Studio', live_agent_use: 'yes' } },
      { likeness: { consent_ref: 'consent-1' } },
      { likeness: { real_person: true, consent_ref: '' } },
      { likeness: { real_person: false, extra: 1 } },
    ]) {
      expect(validateCharacterFolder(characterFolder(sheet)).ok, JSON.stringify(sheet)).toBe(false);
    }
  });

  it("refuses to place a real person's likeness without consent_ref on a receptionist", async () => {
    const home = makeHome();
    const folder = characterFolder({ likeness: { real_person: true } });
    expect(validateCharacterFolder(folder).ok).toBe(true);

    const imported = importCharacterFromFolder(home, 'front-desk', folder, {
      adapter: 'character.local',
      source: folder,
    });
    expect(imported.ok).toBe(false);
    if (imported.ok) return;
    expect(imported.errors).toEqual([
      {
        file: 'character.yaml:sheet.likeness.consent_ref',
        message: "a real person's likeness needs consent_ref before it can be placed on a receptionist",
      },
    ]);
    expect(readInstalledCharacter(home, 'front-desk')).toBeNull();

    const ctx = { home } as Parameters<typeof characterShowOperation.handler>[0];
    const shown = await characterShowOperation.handler(ctx, { slug: 'front-desk' as Slug });
    expect(shown.installed).toBe(false);
  });

  it('keeps the previous character when a refused likeness is imported over it', () => {
    const home = makeHome();
    const first = importCharacterFromFolder(home, 'front-desk', defaultCharacterDir(), {
      adapter: 'default',
      source: 'default',
    });
    expect(first.ok).toBe(true);

    const folder = characterFolder({ likeness: { real_person: true } });
    expect(
      importCharacterFromFolder(home, 'front-desk', folder, { adapter: 'character.local', source: folder }).ok,
    ).toBe(false);
    const kept = readInstalledCharacter(home, 'front-desk');
    expect(kept?.id).toBe(first.ok ? first.character.id : 'never');
    expect(existsSync(join(kept?.dir ?? '', 'character.yaml'))).toBe(true);
  });

  it('refuses a licence that does not allow live-agent use', () => {
    const home = makeHome();
    const folder = characterFolder({ licence: { holder: 'Example Studio', live_agent_use: false } });
    const imported = importCharacterFromFolder(home, 'front-desk', folder, {
      adapter: 'character.local',
      source: folder,
    });
    expect(imported.ok).toBe(false);
    if (imported.ok) return;
    expect(imported.errors.map((e) => e.file)).toEqual(['character.yaml:sheet.licence.live_agent_use']);
  });

  it('places a consented likeness and a fictional character, and shows their licence and likeness', async () => {
    const home = makeHome();
    const consented = characterFolder({
      licence: { holder: 'Example Studio', live_agent_use: true },
      likeness: { real_person: true, consent_ref: 'consent-2026-12-16' },
    });
    expect(
      importCharacterFromFolder(home, 'front-desk', consented, { adapter: 'character.local', source: consented }).ok,
    ).toBe(true);

    const ctx = { home } as Parameters<typeof characterShowOperation.handler>[0];
    const shown = await characterShowOperation.handler(ctx, { slug: 'front-desk' as Slug });
    expect(shown.sheet?.licence).toEqual({ holder: 'Example Studio', live_agent_use: true });
    expect(shown.sheet?.likeness).toEqual({ real_person: true, consent_ref: 'consent-2026-12-16' });

    const fictional = characterFolder({ likeness: { real_person: false } });
    expect(
      importCharacterFromFolder(home, 'back-desk', fictional, { adapter: 'character.local', source: fictional }).ok,
    ).toBe(true);
  });

  it('passes the default Doorway character', () => {
    const validation = validateCharacterFolder(defaultCharacterDir());
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.manifest.name).toBe('Doorway');
    expect(placementRefusals(validation.manifest)).toEqual([]);

    const home = makeHome();
    const imported = importCharacterFromFolder(home, 'front-desk', defaultCharacterDir(), {
      adapter: 'default',
      source: 'default',
    });
    expect(imported.ok).toBe(true);
  });
});
