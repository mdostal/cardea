// The sole `ApprovalsPort` implementation in standalone mode (F6b, D41).
// Stores pending approvals in the registry SQLite database and applies an approved record once
// through the operations registry with `via: 'cli'` and `confirmedVia: 'prompt'`.
import type { HomePath } from '../../home/resolve.js';
import { createOperationContext } from '../../operations/context.js';
import { RefusedOperationError, RejectedApprovalError } from '../../operations/registry.js';
import type { OperationRegistry, OperationServices } from '../../operations/types.js';
import { gateApprovalRequired } from './gate.js';
import type { ApprovalRequest, ApprovalResult, ApprovalsPort, AskAgainResult, PendingApproval } from './port.js';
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

  const port: ApprovalsPort = {
    request(req: ApprovalRequest): Promise<PendingApproval> {
      return run((store) => store.request(req));
    },

    list(): Promise<PendingApproval[]> {
      return run((store) => store.listPending());
    },

    ranOut(): Promise<PendingApproval[]> {
      return run((store) => store.listRanOut());
    },

    async askAgain(id, by): Promise<AskAgainResult> {
      let record = await run((store) => store.get(id));
      if (record === undefined) return { ok: false, reason: 'not_found', message: `No approval with id "${id}".` };
      if (record.status === 'pending' && record.expiresAt <= now()) {
        record = await run((store) => store.markExpired(id, by));
      }
      if (record.status !== 'expired') {
        return {
          ok: false,
          reason: 'not_ran_out',
          message: `Approval "${id}" did not run out; only a request that ran out can be asked again.`,
        };
      }
      if (record.askedAgainAs != null) {
        return {
          ok: false,
          reason: 'asked_again',
          message: `Approval "${id}" was already asked again as "${record.askedAgainAs}".`,
        };
      }
      if (record.ranOutUntil == null || record.ranOutUntil <= now()) {
        return {
          ok: false,
          reason: 'gone',
          message: `Approval "${id}" ran out more than 30 days ago and its change is gone; ask for it again where it was asked.`,
        };
      }
      const operation = deps.ops.get(record.operation);
      if (operation === undefined) {
        return { ok: false, reason: 'refused', message: `${record.operation} no longer exists; nothing was asked.` };
      }
      const input: unknown = JSON.parse(record.inputJson);
      if (!operation.input.safeParse(input).success) {
        return {
          ok: false,
          reason: 'refused',
          message: `The change of approval "${id}" is no longer valid for ${record.operation}; nothing was asked.`,
        };
      }
      // Checked again against today's settings, exactly as a new request would be; it only ever waits for a person.
      let gated: Awaited<ReturnType<typeof gateApprovalRequired>>;
      try {
        gated = await gateApprovalRequired({
          op: operation,
          input,
          surface: record.surface,
          approvals: port,
          check: { home: deps.home, services: deps.services },
          always: true,
          ...(record.requester == null ? {} : { requester: record.requester }),
        });
      } catch (error) {
        if (error instanceof RefusedOperationError) return { ok: false, reason: 'refused', message: error.message };
        throw error;
      }
      if (!gated.gated) throw new Error('An approval asked again always waits for a person.');
      const newId = gated.payload.data.pending_approval.id;
      await run((store) => store.markAskedAgain(id, newId));
      const fresh = await run((store) => store.get(newId));
      if (fresh === undefined) throw new Error(`Approval ${newId} not found`);
      return { ok: true, approval: fresh };
    },

    async approve(id, approver, opts): Promise<ApprovalResult> {
      const open = await stillPending(id, approver);
      if (!open.ok) {
        // A decided approval of a code-checked operation tried again is a replay (D93): recorded as such.
        if (open.reason === 'already_applied' || open.reason === 'refused') {
          const record = await run((store) => store.get(id));
          if (record !== undefined && deps.ops.get(record.operation)?.terminalCode === true) {
            await run((store) => store.markRejected(id, 'replayed', approver));
          }
        }
        return open;
      }
      const record = open.approval;
      const operation = deps.ops.get(record.operation);
      if (operation?.terminalCode === true && opts?.codeConfirmed !== true) {
        await run((store) => store.markRejected(id, 'wrong_code', approver));
        return {
          ok: false,
          reason: 'rejected',
          message: `Approval "${id}" needs the code shown at the terminal typed back; nothing changed.`,
        };
      }

      const storedInput: unknown = JSON.parse(record.inputJson);
      const held = await run((store) => store.held(id));
      const secrets = new Map([...held, ...(opts?.secrets ?? [])]);
      const ctx = createOperationContext({
        home: deps.home,
        via: 'cli',
        actor: 'operator',
        confirmedVia: 'prompt',
        requestedVia: record.surface,
        approvalId: id,
        services: deps.services,
        ...(opts?.secrets === undefined && held.size === 0 ? {} : { secrets }),
      });
      let output: unknown;
      try {
        output = await deps.ops.invoke(ctx, record.operation, storedInput, { confirmed: true });
      } catch (error) {
        if (!(error instanceof RejectedApprovalError)) throw error;
        // It can never apply as approved: closed, so it cannot be tried again, and audited with why.
        await run((store) => store.markRejected(id, error.reason, approver, { close: true }));
        return { ok: false, reason: 'rejected', message: error.message };
      }
      const updated = await run((store) => store.markApplied(id, approver));
      return { ok: true, approval: updated, output };
    },

    async rejectCode(id, approver): Promise<void> {
      const record = await run((store) => store.get(id));
      if (record === undefined) return;
      await run((store) => store.markRejected(id, 'wrong_code', approver));
    },

    async refuse(id, approver): Promise<ApprovalResult> {
      const open = await stillPending(id, approver);
      if (!open.ok) return open;
      const updated = await run((store) => store.markRefused(id, approver));
      return { ok: true, approval: updated, output: { refused: true, id } };
    },
  };
  return port;

  /** The approval `id` while it can still be decided; an expired one is marked so on the way. */
  async function stillPending(
    id: string,
    approver: string,
  ): Promise<{ ok: true; approval: PendingApproval } | (ApprovalResult & { ok: false })> {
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
    return { ok: true, approval: record };
  }
}
