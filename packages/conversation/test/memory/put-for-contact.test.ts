import { describe, expect, it } from 'vitest';
import { type ContactRef, MemoryRefusedError } from '../../src/index.js';
import { createBuiltinMemory } from '../../src/public.js';
import { createInMemoryStorage } from '../../src/testing/index.js';

describe('M5.92 putForContact', () => {
  it('operator write, assurance-gated read', async () => {
    const kv = createInMemoryStorage().forAdapter('memory.builtin');
    const memory = createBuiltinMemory(kv);

    const contactId = 'ct_example000000000000000001';
    const attested: ContactRef = { contactId, assurance: 'carrier_attested' };
    const claimed: ContactRef = { contactId, assurance: 'claimed' };
    const other: ContactRef = { contactId: 'ct_example000000000000000002', assurance: 'carrier_attested' };

    await memory.putForContact?.(contactId, 'plan', 'pro-annual');

    expect(await memory.get('plan', { contact: attested })).toBe('pro-annual');
    expect((await memory.entry('plan', { contact: attested }))?.provenance).toBe('operator');

    // Claimed read returns undefined (assurance-gated) and claimed put throws MemoryRefusedError('assurance').
    expect(await memory.get('plan', { contact: claimed })).toBeUndefined();
    await expect(memory.put('plan', 'tampered', { contact: claimed })).rejects.toThrow(MemoryRefusedError);

    // Another contact id returns nothing.
    expect(await memory.get('plan', { contact: other })).toBeUndefined();
  });
});
