// The operation scopes, in a module with no imports so a surface (the event stream route) can check
// them without reaching the operation types and what they import.

/**
 * What a caller may do: `read` looks, `read_sensitive` reads caller records and transcripts,
 * `write` changes a receptionist or the instance, `admin` changes access. Enforcing scopes per
 * token is the surface layer's job (f6b-scopes-tokens); handlers only read `ctx.scopes`.
 */
export const OPERATION_SCOPES = ['read', 'read_sensitive', 'write', 'admin'] as const;
export type OperationScope = (typeof OPERATION_SCOPES)[number];
