import { describe, expect, it } from 'vitest';
import { adapterCli, homeWith } from '../support/adapter-home.js';
import { faq, running } from './fixtures.js';

describe('R0.14 memory swap (B5.11)', () => {
  it("swap leaves both sides' data untouched", async () => {
    const { studio, swap } = await running();
    const reader = studio.public();
    await studio.put('hours', faq, { visibility: 'public', provenance: 'operator' });
    expect(await reader.list()).toEqual([faq]);
    await swap('memory.other');
    expect(await reader.list()).toEqual([]);
    expect(await studio.get('hours')).toBeUndefined();
    await studio.put('hours', 'other');
    await swap('memory.builtin');
    expect(await studio.get('hours')).toEqual(faq);
    expect(await reader.get('hours')).toEqual(faq);
    await swap('memory.other');
    expect(await studio.get('hours')).toBe('other');
  });
  it('neighbour unchanged', async () => {
    const { studio, annex, swap } = await running();
    await annex.put('key', 'annex');
    await swap('memory.other');
    await studio.put('key', 'studio');
    expect(await annex.get('key')).toBe('annex');
  });
  it('lists only memory and checks put/get/public offline', async () => {
    const home = await homeWith('studio');
    const cli = adapterCli(home);
    const result = await cli.run('adapters', 'list', '--capability', 'memory', '--json');
    expect(JSON.parse(result.out)).toMatchObject({
      capabilities: ['memory'],
      adapters: [{ adapter: 'memory.builtin' }, { adapter: 'memory.mcp' }, { adapter: 'memory.mnemosyne' }],
    });
    const check = await cli.run('adapters', 'check', 'studio', 'memory');
    expect(check.code).toBe(0);
    expect(check.out).toContain('put/get/public');
    const runtime = cli.mechanism.open(home);
    try {
      expect(await runtime.memory('studio').public().list()).toEqual([]);
      expect(await runtime.memory('studio').get('probe')).toBeUndefined();
    } finally {
      await runtime.close();
    }
  });
});
