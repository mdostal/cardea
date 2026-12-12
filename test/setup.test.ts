import { describe, expect, it } from 'vitest';

describe('test setup', () => {
  it('sets CARDEA_TEST=1 for every test process', () => {
    expect(process.env.CARDEA_TEST).toBe('1');
  });
});
