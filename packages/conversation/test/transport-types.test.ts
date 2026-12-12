// Uses web globals only: no node: import in this file.
import { describe, expect, it } from 'vitest';
import type { Transport } from '../src/index.js';

describe('Transport port', () => {
  it('Transport is implementable with web globals only', async () => {
    const controller = new AbortController();
    const sent: Uint8Array[] = [];
    const terminated: string[] = [];
    async function* inbound(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2]);
      yield new Uint8Array([3]);
    }
    const transport: Transport = {
      inbound: inbound(),
      send: async (frame) => {
        sent.push(frame);
      },
      close: async () => controller.abort(),
      signal: controller.signal,
      terminate: async (sessionId, reasonCode) => {
        if (!controller.signal.aborted) terminated.push(`${sessionId}:${reasonCode}`);
        controller.abort();
      },
    };

    for await (const frame of transport.inbound) await transport.send(frame);
    expect(sent.map((frame) => [...frame])).toEqual([[1, 2], [3]]);

    await transport.terminate('s1', 'operator_kill', { speak: 'Goodbye.' });
    await transport.terminate('s1', 'operator_kill');
    expect(terminated).toEqual(['s1:operator_kill']);
    expect(transport.signal.aborted).toBe(true);
  });
});
