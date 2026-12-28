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
  /**
   * Who asked, as the surface knows them (PANT-3542): `token:<id>`, `ui`, `mcp:<token or client>` or `cli`. Requests
   * from one requester may be approved together. Never a secret.
   */
  requester?: string;
  /** What the thing to be changed holds now, for an operation that can say (PANT-3542). */
  target?: ApprovalTarget;
}

/** One value a request would change, as it was when the request was made (PANT-3542). */
export interface ApprovalTarget {
  /** The setting or field, in the words of the operation, e.g. `booking.mode`. */
  name: string;
  /** Its value then, as text; `null` when it was not set. */
  value: string | null;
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
  /** Who asked; null for a request made before PANT-3542. */
  requester?: string | null;
  /** The value the request would change, as it was when it was made. */
  target?: ApprovalTarget | null;
  /** Until when an expired request is listed under "Ran out" and can be asked again. */
  ranOutUntil?: number | null;
  /** The id of the request a person made from this expired one. */
  askedAgainAs?: string | null;
}

export type ApprovalResult =
  | { ok: true; approval: PendingApproval; output: unknown }
  | { ok: false; reason: 'not_found' | 'expired' | 'already_applied' | 'refused' | 'rejected'; message: string };

export type AskAgainResult =
  | { ok: true; approval: PendingApproval }
  | { ok: false; reason: 'not_found' | 'not_ran_out' | 'asked_again' | 'gone' | 'refused'; message: string };

export interface ApprovalsPort {
  request(req: ApprovalRequest): Promise<PendingApproval>;
  list(): Promise<PendingApproval[]>;
  /** Expired requests still kept (30 days), newest first, that nobody asked again yet (PANT-3542). */
  ranOut(): Promise<PendingApproval[]>;
  /**
   * Makes a new pending request with the change of the expired request `id`, after checking it again against
   * today's settings. It never applies anything: the new request waits for a person like any other. Only a person
   * asks again, at a terminal or in a signed-in browser; API and MCP have no way to (D41).
   */
  askAgain(id: string, by: string): Promise<AskAgainResult>;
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
