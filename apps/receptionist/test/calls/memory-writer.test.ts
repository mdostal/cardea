import { describe, expect, it } from 'vitest';
import { finishCall } from '../../src/calls/finish.js';
import { createInMemoryMemory, type MemoryCapability, MemoryRefusedError } from '../../src/calls/memory-seam.js';
import { rememberCall } from '../../src/calls/memory-writer.js';
import { ATTESTED, CLAIMED, endedConversation, finishDeps, memorySpy, NOW } from './support.js';

const RECORD = {
  callId: 'session-1',
  endedAt: NOW,
  outcome: 'message_taken',
  summary: 'The caller says they are Sam.',
} as const;
const TAKEN = { action: { type: 'take_message', message: { callerName: 'Sam' } }, cause: 'decision' } as const;

describe('rememberCall', () => {
  it('carrier-attested contacts are remembered', async () => {
    const memory = memorySpy();
    expect(await rememberCall(memory, ATTESTED, RECORD)).toBe('remembered');
    const opts = { contact: ATTESTED, visibility: 'private', provenance: 'summary' };
    expect(memory.puts).toEqual([
      { key: 'call/session-1', value: RECORD, opts },
      { key: 'last_call', value: RECORD, opts: { ...opts, scope: 'install' } },
    ]);
    expect(await memory.get('last_call', { contact: ATTESTED })).toEqual(RECORD);
    expect(await memory.get('last_call', { contact: CLAIMED })).toBeUndefined();

    const deps = finishDeps({ memory: memorySpy() });
    await finishCall(deps, endedConversation(TAKEN, { contact: ATTESTED }), { by: 'engine' });
    expect(deps.sink.entries[0]?.memory).toBe('remembered');
  });

  it('claimed contacts are not', async () => {
    const memory = memorySpy();
    expect(await rememberCall(memory, CLAIMED, RECORD)).toBe('not remembered: assurance');
    expect(memory.puts).toEqual([]);
    expect(memory.inner.entries()).toEqual([]);

    const deps = finishDeps({ memory });
    await finishCall(deps, endedConversation(TAKEN, { contact: CLAIMED }), { by: 'engine' });
    expect(memory.inner.entries()).toEqual([]);
    expect(deps.sink.entries[0]?.memory).toBe('not remembered: assurance');
  });

  it('the contract refuses a private write for a claimed contact, and a refusal is recorded', async () => {
    await expect(
      createInMemoryMemory().put('last_call', 'x', { contact: CLAIMED, visibility: 'private' }),
    ).rejects.toBeInstanceOf(MemoryRefusedError);
    const refusing: MemoryCapability = {
      put: async () => {
        throw new MemoryRefusedError('assurance');
      },
      get: async () => undefined,
    };
    expect(await rememberCall(refusing, ATTESTED, RECORD)).toBe('not remembered: assurance');
    const broken: MemoryCapability = { put: async () => Promise.reject(new Error('disk')), get: async () => undefined };
    expect(await rememberCall(broken, ATTESTED, RECORD)).toBe('not remembered: error');
  });
});
