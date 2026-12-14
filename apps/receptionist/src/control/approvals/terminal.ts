// The sole `ApprovalsPort` implementation in standalone mode (F6b, D41).
// Stores pending approvals in the registry SQLite database and applies an approved record once
// through the operations registry with `via: 'cli'` and `confirmedVia: 'prompt'`.
import type { HomePath } from '../../home/resolve.js';
import { createOperationContext } from '../../operations/context.js';
import type { OperationRegistry, OperationServices } from '../../operations/types.js';
import type { ApprovalRequest, ApprovalResult, ApprovalsPort, PendingApproval } from './port.js';
import { type ApprovalStore, withApprovalsStore } from './store.js';

export interface TerminalApprovalsDeps {
  home: HomePath;
  ops: OperationRegistry;
  services: OperationServices;
  /** Optional pre-opened store (for tests); otherwise opens `<home>/instance.db` per call. */
  store?: ApprovalStore;
  now?: () => number;
}

/** Creates the terminal-backed `ApprovalsPort` implementation. */
export function createTerminalApprovals(deps: TerminalApprovalsDeps): ApprovalsPort {
  const now = deps.now ?? (() => Date.now());

  async function run<T>(fn: (store: ApprovalStore) => Promise<T>): Promise<T> {
    if (deps.store !== undefined) return fn(deps.store);
    return withApprovalsStore(deps.home, fn, now);
  }

  return {
    request(req: ApprovalRequest): Promise<PendingApproval> {
      return run((store) => store.request(req));
    },

    list(): Promise<PendingApproval[]> {
      return run((store) => store.listPending());
    },

    async approve(id, approver, opts): Promise<ApprovalResult> {
      const record = await run((store) => store.get(id));
      if (record === undefined) {
        return { ok: false, reason: 'not_found', message: `No approval with id "${id}".` };
      }
      if (record.status === 'applied') {
        return { ok: false, reason: 'already_applied', message: `Approval "${id}" was already applied.` };
      }
      if (record.status === 'refused') {
        return { ok: false, reason: 'refused', message: `Approval "${id}" was already refused.` };
      }
      if (record.status === 'expired' || record.expiresAt <= now()) {
        await run((store) => store.markExpired(id, approver));
        return { ok: false, reason: 'expired', message: `Approval "${id}" has expired.` };
      }

      const storedInput: unknown = JSON.parse(record.inputJson);
      const ctx = createOperationContext({
        home: deps.home,
        via: 'cli',
        actor: 'operator',
        confirmedVia: 'prompt',
        requestedVia: record.surface,
        approvalId: id,
        services: deps.services,
        ...(opts?.secrets === undefined ? {} : { secrets: opts.secrets }),
      });
      const output = await deps.ops.invoke(ctx, record.operation, storedInput, { confirmed: true });
      const updated = await run((store) => store.markApplied(id, approver));
      return { ok: true, approval: updated, output };
    },
  };
}
