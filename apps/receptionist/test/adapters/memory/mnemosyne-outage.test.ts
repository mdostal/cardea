// M6.72: given a Mnemosyne that stops in a call, when the call goes on and ends,
// then the caller notices nothing and the card arrives once it is back.
import {
  createConversation,
  createRulesProvider,
  defaultLimits,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
} from '@cardea/conversation';
import { createInMemoryStorage } from '@cardea/conversation/testing';
import { describe, expect, it } from 'vitest';
import {
  createMemoryMnemosyneDescriptor,
  createMnemosyneMemoryAdapter,
  type MnemosyneAuditEvent,
} from '../../../src/adapters/memory/mnemosyne/index.js';
import { createFixtureMnemosyneServer } from '../../support/mnemosyne-fixture.js';

function fakeModel(): LlmAdapter {
  let turn = 0;
  return {
    id: 'llm.test',
    async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
      turn++;
      return {
        value: { say: `Reply ${turn}.`, action: null } as unknown as T,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: 'stop',
        model: 'test-1',
      };
    },
  };
}

describe('M6.72 Mnemosyne outage resilience', () => {
  it('lets a call continue when Mnemosyne stops and delivers the queued card once it is back', async () => {
    const server = createFixtureMnemosyneServer();
    const key = server.issueKey('install-outage', ['company', 'receptionist:studio']);
    const sharedStorage = createInMemoryStorage();
    const adapterStorage = sharedStorage.forAdapter('memory.mnemosyne');
    const audits: MnemosyneAuditEvent[] = [];

    const adapter1 = createMnemosyneMemoryAdapter({
      scopeId: 'studio',
      client: server.connect('install-outage', key),
      defaultLevel: 'receptionist:studio',
      storage: adapterStorage,
      onAudit: (e) => audits.push(e),
    });

    // Mnemosyne stops mid-call.
    server.down = true;

    const contact = { contactId: 'contact-outage-1', assurance: 'carrier_attested' as const };
    const conv = await createConversation(
      {
        rules: createRulesProvider({ shipped: 'Answer briefly.' }).rules(),
        limits: { ...defaultLimits, maxCostUnits: 1_000_000 },
        llm: fakeModel(),
        guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
        clock: { now: () => 1_000 },
        allowedTargets: [],
        memory: adapter1,
        memoryKeys: ['card', 'last_call'],
        scriptedLines: { apology: 'Sorry?', limit: 'Goodbye.', refusal: 'No.', handoff: 'I will take a message.' },
      },
      { sessionId: 'sess-mnem-outage-1', contact },
    );

    const replies: string[] = [];
    for await (const ev of conv.handler(
      {
        sessionId: 'sess-mnem-outage-1',
        contact,
        modality: 'text',
        parts: [{ type: 'text', text: 'Hi, checking on my order.', origin: 'party' }],
      },
      new AbortController().signal,
    )) {
      if (ev.type === 'reply') {
        for (const p of ev.reply.parts) {
          if (p.type === 'text') replies.push(p.text);
        }
      }
    }

    // Caller notices nothing.
    expect(replies).toEqual(['Reply 1.']);
    expect(audits.some((a) => a.kind === 'outage')).toBe(true);

    // Call ends and writes the updated card while Mnemosyne is still down -> queued in cardea.db.
    const card = { name: 'Pat Example', note: 'Checked on order #404' };
    await adapter1.put('card', card, { contact, provenance: 'summary' });

    const statsWhileDown = await adapter1.queueStats();
    expect(statsWhileDown.queued).toBe(1);
    expect(statsWhileDown.dropped).toBe(0);

    // Doctor reports the queued write.
    const descriptor = createMemoryMnemosyneDescriptor({
      doctorStorage: () => adapterStorage,
    });
    const findings = (await descriptor.doctor?.({} as never)) ?? [];
    expect(findings.some((f) => f.level === 'warn' && f.message.includes('1 queued'))).toBe(true);

    // Mnemosyne comes back; a new adapter instance (simulating restart) drains the queue.
    server.down = false;
    const adapter2 = createMnemosyneMemoryAdapter({
      scopeId: 'studio',
      client: server.connect('install-outage', key),
      defaultLevel: 'receptionist:studio',
      storage: adapterStorage,
    });

    const delivered = await adapter2.flushQueue();
    expect(delivered).toBe(1);
    expect(await adapter2.queueStats()).toEqual({ queued: 0, dropped: 0 });
    expect(await adapter2.get('card', { contact })).toEqual(card);
  });
});
