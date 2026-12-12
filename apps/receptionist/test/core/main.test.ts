import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../../src/core/main.ts', import.meta.url), 'utf8');

describe('composition root', () => {
  it('builds its default logger with createLogger, never a plain pino default', () => {
    expect(source).toMatch(/from '\.\.\/log\/logger\.js'/);
    expect(source).toMatch(/opts\.logger \?\? createLogger\(\)/);
    expect(source).not.toMatch(/from 'pino'/);
  });
});
