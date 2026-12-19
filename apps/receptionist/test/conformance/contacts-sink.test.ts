// PANT-2880: every `contacts_sink` adapter passes the conformance suite. `contacts_sink.none` is the
// only one in this build; the in-memory reference shows a sink that keeps records passes too, and the
// flattening sink shows the suite fails one that copies the guest's words into the trusted half.

import { testScope } from '@cardea/conversation/testing';
import * as vitest from 'vitest';
import { contactsSinkNone } from '../../src/adapters/contacts-sink/none.js';
import { CONTACTS_SINK_NONE_ID } from '../../src/contracts/contacts-sink.js';
import { createFlatteningSink, createMemorySink } from '../support/contacts-sink-memory.js';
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
