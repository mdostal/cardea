// Reserved port for human approval of safety-critical operations (F6b, D41).
// An external service (such as Consus in Pantheon mode) can replace the terminal implementation
// later; in standalone mode, `terminal.ts` is the sole implementation (test-enforced).
import type { OperationVia } from '../../operations/types.js';

export type ApprovalStatus = 'pending' | 'applied' | 'expired' | 'refused';

export interface ApprovalRequest {
  operation: string;
  receptionistSlug?: string | null;
  input: unknown;
  summary: string;
  surface: OperationVia;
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
  | { ok: false; reason: 'not_found' | 'expired' | 'already_applied' | 'refused'; message: string };

export interface ApprovalsPort {
  request(req: ApprovalRequest): Promise<PendingApproval>;
  list(): Promise<PendingApproval[]>;
  approve(id: string, approver: string): Promise<ApprovalResult>;
}
