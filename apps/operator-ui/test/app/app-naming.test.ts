// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('S12.07 reserves Install Cardea for product setup', () => {
  const src = fileURLToPath(new URL('../../src/', import.meta.url));
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = readFileSync(join(src, file), 'utf8');
    expect(source, file).not.toMatch(/install\s+cardea/i);
    if (file.endsWith('InstallCard.tsx')) expect(source).toContain('Add the Cardea app');
  }
});
