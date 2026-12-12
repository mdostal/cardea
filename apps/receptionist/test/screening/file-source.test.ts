import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileConfigSource, ScreeningConfigError } from '../../src/screening/index.js';
import { baseInput } from './fixtures.js';

describe('file config source', () => {
  it('loads and validates a JSON file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cardea-screening-'));
    try {
      const good = join(dir, 'good.json');
      await writeFile(good, JSON.stringify(baseInput()));
      expect((await fileConfigSource(good).load()).receptionistName).toBe('Example Studio');

      const bad = join(dir, 'bad.json');
      await writeFile(bad, JSON.stringify({ ...baseInput(), extra: 1 }));
      await expect(fileConfigSource(bad).load()).rejects.toBeInstanceOf(ScreeningConfigError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
