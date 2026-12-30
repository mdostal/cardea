import {
  type ApprovalAsk,
  ApprovalError,
  type ApprovalOutcome,
  type ApprovalState,
  type ApprovalStatus,
  type ApprovalsClient,
} from '../../src/contracts/send-approvals.js';

/** A Human Review that keeps every request in memory, approves on command and hands out once. */
export function fakeService() {
  const asks: ApprovalAsk[] = [];
  const results: { id: string; outcome: ApprovalOutcome; note?: string }[] = [];
  const states = new Map<string, ApprovalState>();
  const bodies = new Map<string, ApprovalAsk>();
  const used = new Set<string>();
  const uses: { id: string; threadState: string }[] = [];
  let reachable = true;
  const reach = () => {
    if (!reachable) throw new ApprovalError('unreachable', 'Human Review could not be reached');
  };
  const statusOf = (id: string): ApprovalStatus => ({
    requestId: id,
    requestHash: `hash-${id}`,
    state: states.get(id) ?? 'pending',
  });
  const client: ApprovalsClient = {
    async ask(ask) {
      reach();
      asks.push(ask);
      const id = `req-${asks.length}`;
      bodies.set(id, ask);
      return statusOf(id);
    },
    async status(id) {
      reach();
      return statusOf(id);
    },
    async use(id, hash, threadState) {
      reach();
      uses.push({ id, threadState });
      if (hash !== `hash-${id}`) throw new ApprovalError('hash-mismatch', 'not that request');
      if (states.get(id) !== 'approved' || used.has(id)) throw new ApprovalError('not-approved', 'not approved');
      const ask = bodies.get(id);
      if (ask?.thread !== undefined && ask.thread.state !== threadState)
        throw new ApprovalError('thread-changed', 'the conversation changed');
      used.add(id);
      states.set(id, 'used');
      return { body: ask?.body ?? '', to: ask?.to ?? [], ...(ask?.subject ? { subject: ask.subject } : {}) };
    },
    async result(id, outcome, note) {
      reach();
      results.push({ id, outcome, ...(note === undefined ? {} : { note }) });
    },
  };
  return {
    client,
    asks,
    results,
    uses,
    approve: (id: string) => states.set(id, 'approved'),
    set: (id: string, state: ApprovalState) => states.set(id, state),
    down: () => {
      reachable = false;
    },
    up: () => {
      reachable = true;
    },
  };
}
