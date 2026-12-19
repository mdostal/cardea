// PANT-2880: every `contacts_sink` adapter passes the conformance suite. `contacts_sink.none` keeps
// nothing; the in-memory reference shows a sink that keeps records passes too, and the flattening sink
// shows the suite fails one that copies the guest's words into the trusted half. `contacts_sink.rolodex`
// (PANT-2882) runs against a fake `rolodex serve` that behaves as Rolodex `dev` does; where Rolodex
// differs from the suite the test is an expected failure that names why (KNOWN_GAPS).

import { Secret } from '@cardea/conversation';
import { testScope } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { contactsSinkNone } from '../../src/adapters/contacts-sink/none.js';
import { contactsSinkRolodex, createRolodexSink } from '../../src/adapters/contacts-sink/rolodex.js';
import { CONTACTS_SINK_NONE_ID, type ContactProposal } from '../../src/contracts/contacts-sink.js';
import { createFlatteningSink, createMemorySink } from '../support/contacts-sink-memory.js';
import { asProposal, fakeRolodexService, withKnownGaps } from '../support/contacts-sink-rolodex.js';
import { contactsSinkConformance, envelopeProblems, proposalOf } from './contacts-sink.suite.js';

contactsSinkConformance(
  {
    id: contactsSinkNone.id,
    create: async () =>
      contactsSinkNone.create(
        testScope('front-desk', CONTACTS_SINK_NONE_ID),
        contactsSinkNone.settingsSchema.parse({}),
      ),
  },
  vitest,
);

contactsSinkConformance({ id: 'contacts_sink.memory-reference', create: async () => createMemorySink() }, vitest);

contactsSinkConformance(
  {
    id: contactsSinkRolodex.id,
    create: async () => {
      const rolodex = fakeRolodexService();
      const ledger = new Map<string, string>();
      const sink = createRolodexSink({
        settings: { mode: 'serve', url: 'https://rolodex.example', scope: 'client:acme' },
        token: Secret.of('rolodex-conformance-token-0123456789'),
        fetch: rolodex.fetch,
        storage: { get: async (k) => ledger.get(k), set: async (k, v) => void ledger.set(k, v) },
      });
      const ids = new Set<string>();
      return {
        ...sink,
        async propose(proposal: ContactProposal) {
          const result = await sink.propose(proposal);
          if (result.status !== 'not_kept') ids.add(result.id);
          return result;
        },
        held: () =>
          [...ids].flatMap((id) => {
            const card = rolodex.card(id);
            return card ? [asProposal(card)] : [];
          }),
      };
    },
  },
  withKnownGaps(vitest),
);

vitest.describe('the suite catches a sink that flattens the untrusted envelope', () => {
  vitest.it('reports the guest’s words found in the trusted half', async () => {
    const input = proposalOf();
    const sink = createFlatteningSink();
    await sink.propose(input);
    const problems = envelopeProblems(input, (await sink.held?.()) ?? []);
    vitest.expect(problems.length).toBeGreaterThan(0);
    vitest.expect(problems[0]).toMatch(/untrusted text reached the trusted half/);
    vitest.expect(envelopeProblems(input, (await createMemorySink().held?.()) ?? [])).toEqual([]);
  });
});
