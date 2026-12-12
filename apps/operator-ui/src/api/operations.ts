// The operations the UI calls, by name, with their input and output types. One line per
// operation: a screen story adds its own line here and nothing else in this file. The names and
// shapes come from the operations registry (D27); the UI has no route of its own.

export interface UntrustedText {
  text: string;
  source: 'party' | 'assistant' | 'operator' | 'summary' | 'translation';
  truncated: boolean;
}

/** Outside text, keyed by the JSON path of the output field it belongs to (the F6b envelope). */
export type Untrusted = Record<string, UntrustedText>;

export interface ReceptionistSummary {
  slug: string;
  level: string;
}

/** One entry of `approvals.list` (the operation behind `cardea approvals list`, f6b-approvals). */
export interface PendingApprovalEntry {
  id: string;
  /** The described change: `describe(input)` or a fixed text from the operation name and typed fields. */
  summary: string;
  /** The surface that asked: `api`, `mcp` or `cli`. */
  surface: string;
  /** ISO 8601 time, or milliseconds since the epoch. */
  expires_at: string | number;
  operation?: string;
  receptionist_slug?: string | null;
}

export interface Operations {
  'receptionist.list': { input: Record<string, never>; output: { receptionists: ReceptionistSummary[] } };
  'approvals.list': { input: Record<string, never>; output: { approvals: PendingApprovalEntry[] } };
}

export type OperationName = keyof Operations;
export type OperationInput<N extends OperationName> = Operations[N]['input'];
export type OperationOutput<N extends OperationName> = Operations[N]['output'];
