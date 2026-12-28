// S9.06: Given the default character, When it is validated, Then it passes.
import { describe, expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { OPTIONAL_CHARACTER_STATES, validateCharacterFolder } from '../../src/character/format.js';

describe('S9.06 bundled default Doorway Voice character', () => {
  it('validates cleanly as a Cardea character folder', () => {
    const result = validateCharacterFolder(defaultCharacterDir());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.manifest.name).toBe('Doorway');
    expect(result.manifest.format_version).toBe(1);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]?.format).toBe('png');
    expect(result.fallbacks).toEqual([...OPTIONAL_CHARACTER_STATES]);
  });
});
