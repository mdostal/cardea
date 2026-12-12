import { describe, expect, it } from 'vitest';
import { createCallHost } from '../../src/calls/host.js';
import { createInMemoryMemory } from '../../src/calls/memory-seam.js';
import { LAST_CALL_KEY } from '../../src/calls/memory-writer.js';
import { ATTESTED, drain, engineConfig, fakeLlm, finishDeps, NOW, OTHER, partyTurn } from './support.js';

const OPTS = { visibility: 'private', provenance: 'summary' } as const;

describe('returning contact', () => {
  it('last call reaches the model as memory data', async () => {
    const memory = createInMemoryMemory();
    await memory.put(
      LAST_CALL_KEY,
      { callId: 'old-1', endedAt: NOW, outcome: 'message_taken', summary: 'Asked about order 1234.' },
      { ...OPTS, contact: ATTESTED },
    );
    await memory.put(
      LAST_CALL_KEY,
      { callId: 'old-2', endedAt: NOW, outcome: 'ended', summary: 'Someone else entirely.' },
      { ...OPTS, contact: OTHER },
    );
    const llm = fakeLlm({ say: 'Welcome back.', action: null });
    const host = createCallHost({
      engine: engineConfig(llm),
      memory,
      finish: finishDeps(),
      newSessionId: () => 'session-r',
    });
    const live = await host.begin({ channelSessionRef: 'console-1', contact: ATTESTED });
    await drain(live.handler(partyTurn(live.sessionId, ATTESTED, 'Hi, it is me again.'), live.signal));

    const first = llm.requests[0];
    expect(first).toBeDefined();
    const memoryParts = first?.input.context.filter((part) => part.origin === 'memory') ?? [];
    expect(memoryParts).toHaveLength(1);
    const text = JSON.stringify(memoryParts);
    expect(text).toContain('Asked about order 1234.');
    // Nothing from another contact, anywhere in the model input.
    const all = JSON.stringify(first?.input);
    expect(all).not.toContain('Someone else entirely.');
    expect(all).not.toContain('old-2');
    // Memory is data, never rules.
    expect(first?.input.rules.text).not.toContain('order 1234');
  });
});
