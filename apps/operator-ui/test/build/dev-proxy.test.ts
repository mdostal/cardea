// @vitest-environment node
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDevHeader } from '../../vite.config';

describe('development proxy', () => {
  it('reads the bearer from a curl-style header file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'operator-ui-header-'));
    const file = join(dir, 'operator.header');
    writeFileSync(file, '# written by cardea token show --header-file\nAuthorization: Bearer tok_dev_0123\n');
    expect(readDevHeader(file)).toBe('Bearer tok_dev_0123');
    writeFileSync(file, 'accept: application/json\n');
    expect(readDevHeader(file)).toBeNull();
  });
});
