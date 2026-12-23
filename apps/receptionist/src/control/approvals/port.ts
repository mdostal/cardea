// Reserved port for human approval of safety-critical operations (F6b, D41).
// An external service (such as Consus in Pantheon mode) can replace the terminal implementation
// later; in standalone mode, `terminal.ts` is the sole implementation (test-enforced).
import type { Secret } from '@cardea/conversation';
import type { OperationVia } from '../../operations/types.js';

export type ApprovalStatus = 'pending' | 'applied' | 'expired' | 'refused';

export interface ApprovalRequest {
  operation: string;
  receptionistSlug?: string | null;
  input: unknown;
  summary: string;
  surface: OperationVia;
  /**
   * Protected values that wait with the request (a calendar link typed in the browser, D41), by the
   * answers key they were asked under. Kept apart from the input, never shown, and deleted when the
   * approval is decided or expires. Handed to the operation only when a person approves it.
   */
  held?: ReadonlyMap<string, Secret>;
}

export interface PendingApproval {
  id: string;
  operation: string;
  receptionistSlug: string | null;
  inputJson: string;
  inputHash: string;
  summary: string;
  surface: OperationVia;
  createdAt: number;
  expiresAt: number;
  status: ApprovalStatus;
}

export type ApprovalResult =
  | { ok: true; approval: PendingApproval; output: unknown }
  | { ok: false; reason: 'not_found' | 'expired' | 'already_applied' | 'refused' | 'rejected'; message: string };

export interface ApprovalsPort {
  request(req: ApprovalRequest): Promise<PendingApproval>;
  list(): Promise<PendingApproval[]>;
  /**
   * Applies a pending approval. `secrets` are the protected values the approving person typed at
   * the terminal for an operation that needs them (`channels.connect`); they are never stored. The
   * values held with the request are handed over too; what the person typed wins.
   */
  approve(
    id: string,
    approver: string,
    opts?: {
      secrets?: ReadonlyMap<string, Secret>;
      /**
       * True only when the person typed back the one-time code shown at this terminal (D93). An
       * operation marked `terminalCode` is never applied without it.
       */
      codeConfirmed?: boolean;
    },
  ): Promise<ApprovalResult>;
  /** Records a wrong code typed back for `id` (D93); the approval stays pending. */
  rejectCode(id: string, approver: string): Promise<void>;
  /** Refuses a pending approval: nothing it asked for happens, and the values held with it are deleted. */
  refuse(id: string, approver: string): Promise<ApprovalResult>;
}
