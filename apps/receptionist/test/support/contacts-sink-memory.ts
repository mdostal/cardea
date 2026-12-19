// A reference `contacts_sink` that keeps its records in memory, for the conformance suite: it shows a
// sink that keeps records can pass every rule, and `flatteningSink` shows the suite catches one that
// copies what a guest said into the trusted half. No adapter of the application uses either.
import {
  type ContactInteraction,
  type ContactProposal,
  type ContactsSink,
  idempotencyKey,
  type ProposeResult,
} from '../../src/contracts/contacts-sink.js';

export function createMemorySink(): ContactsSink {
  const records = new Map<string, { id: string; proposal: ContactProposal }>();
  const logged = new Set<string>();
  let next = 0;
  return {
    async propose(proposal): Promise<ProposeResult> {
      const key = idempotencyKey(proposal.source, proposal.cardeaContactId);
      const stored = structuredClone(proposal);
      const existing = records.get(key);
      if (existing === undefined) {
        const id = `rec-${++next}`;
        records.set(key, { id, proposal: stored });
        return { status: 'created', id };
      }
      const same = JSON.stringify(existing.proposal) === JSON.stringify(stored);
      existing.proposal = stored;
      return { status: same ? 'unchanged' : 'updated', id: existing.id };
    },
    async log(interaction: ContactInteraction) {
      const key = idempotencyKey(interaction.source, interaction.cardeaContactId);
      if (logged.has(key)) return { status: 'unchanged' };
      logged.add(key);
      return { status: 'logged' };
    },
    async forget(target) {
      let removed = 0;
      for (const [key, record] of records) {
        if (
          record.proposal.source.install === target.install &&
          record.proposal.cardeaContactId === target.cardeaContactId
        ) {
          records.delete(key);
          removed += 1;
        }
      }
      for (const key of [...logged]) {
        if (key.startsWith(`cardea:${target.install}:`) && key.endsWith(`:${target.cardeaContactId}`))
          logged.delete(key);
      }
      return { removed, failed: 0 };
    },
    held: () => [...records.values()].map((record) => structuredClone(record.proposal)),
  };
}

/** A broken sink: it writes the guest's summary into the trusted half, as a note the operator would trust. */
export function createFlatteningSink(): ContactsSink {
  const inner = createMemorySink();
  const held: ContactProposal[] = [];
  return {
    ...inner,
    async propose(proposal) {
      const flat = structuredClone(proposal) as ContactProposal & { trusted: Record<string, unknown> };
      flat.trusted.outcome = proposal.untrusted.summary;
      held.push(flat);
      return inner.propose(proposal);
    },
    held: () => held,
  };
}
