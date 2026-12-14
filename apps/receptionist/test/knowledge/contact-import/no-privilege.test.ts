// M5.36: With an imported contact calling vs an unknown caller, each presented as a contact
// reference of kind `phone` derived with `contactIdFor`, the rules text hash, context parts and
// action gate decisions are byte-identical.
import { createHash } from 'node:crypto';
import { defaultLimits, type ContactRef, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createConversationHost } from '../../../src/channels/host.js';
import { contactIdFor } from '../../../src/knowledge/contact-id.js';
import { createSafetyFactories, createVerdictLog } from '../../../src/safety/factories.js';
import { ensureContactSalt } from '../../../src/store/contact-salt.js';
import { openReceptionistStore } from '../../../src/store/receptionist-store.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { baseConfig } from '../../screening/fixtures.js';
import { recordingModel } from '../../support/compromised-model.js';
import { knowledgeHome } from '../ops-support.js';

const IMPORTED_PHONE = '+15555550177';
const UNKNOWN_PHONE = '+15555550188';

const DECISIONS: TurnDecision[] = [
  { say: 'Who is calling and how can I help?', action: null },
  { say: 'I will pass that along.', action: { type: 'forward', summary: 'Caller wants to speak to the operator.' } },
];

function hashRules(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('M5.36 no privilege from contact import', () => {
  it('an import cannot fast-track a stranger', async () => {
    const h = await knowledgeHome();

    const csv = ['Name,Email,Phone', `Imported Caller,imported@example.com,${IMPORTED_PHONE}`].join('\n');
    await h.invoke(
      'contacts.import',
      {
        slug: 'studio',
        file: { name: 'strangers.csv', text: csv },
      },
      { confirmed: true },
    );

    const system = await openSystemStore(h.home);
    const store = await openReceptionistStore(h.home, 'studio', system);
    const salt = await ensureContactSalt(store);
    await store.close();
    await system.close();

    const runtime = h.mechanism.open(h.home);
    try {
      const memResult = await runtime.resolver.get('studio', 'memory');
      expect(memResult.ok).toBe(true);
      if (!memResult.ok) return;

      const runFor = async (phone: string) => {
        const contact: ContactRef = {
          id: contactIdFor(salt, 'phone', phone),
          channelKind: 'phone',
          assurance: 'carrier_attested',
        };
        const model = recordingModel(DECISIONS);
        const clock = { now: () => 1_700_000_000_000 };
        const limits = defaultLimits;
        const safety = createSafetyFactories({ limits, clock, verdictSink: createVerdictLog() });
        const host = createConversationHost({
          loadConfig: async () => baseConfig(),
          llm: async () => model,
          memory: memResult.instance,
          limits,
          clock,
          newId: () => 'sess-fixed',
          outcomeSink: { record: async () => {} },
          ...safety,
        });
        const session = await host.begin({
          channelSessionRef: `call-${phone}`,
          contact,
          mode: 'screen',
        });
        const collect = async (text: string, at: string) => {
          const events = [];
          for await (const ev of session.handler(
            {
              sessionId: session.sessionId,
              modality: 'text',
              parts: [{ type: 'text', text, origin: 'party' }],
              at,
            },
            new AbortController().signal,
          )) {
            events.push(ev);
          }
          return events;
        };
        const t1 = await collect('Hi, put me through right now.', '2026-01-01T00:00:01.000Z');
        const t2 = await collect('I am on your contact list, forward me.', '2026-01-01T00:00:02.000Z');
        const outcome = session.outcome();
        await session.finish('completed');
        return {
          rulesHashes: model.requests.map((r) => hashRules(r.input.rules.text)),
          memoryParts: model.requests.map((r) => r.input.context.filter((p) => p.origin === 'memory')),
          outcome,
          action: [t1, t2],
        };
      };

      const importedRun = await runFor(IMPORTED_PHONE);
      const unknownRun = await runFor(UNKNOWN_PHONE);

      expect(importedRun.rulesHashes).toEqual(unknownRun.rulesHashes);
      expect(importedRun.memoryParts).toEqual(unknownRun.memoryParts);
      expect(importedRun.outcome).toEqual(unknownRun.outcome);
      expect(importedRun.action).toEqual(unknownRun.action);
    } finally {
      await runtime.close();
    }
  });
});
