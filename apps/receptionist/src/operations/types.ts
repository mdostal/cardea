// The operations layer (D27, R0.18). Every operator action is one `Operation` in one registry; the CLI,
// the operator API and the MCP server (F6b) are thin surfaces over it. Operations live in the
// application, never in the engine.
import type { ZodTypeAny, z } from 'zod';
import type { HomePath } from '../home/resolve.js';
import type { AuditActor } from '../log/audit.js';
import type { Slug } from '../store/slug.js';
import type { ReceptionistState } from '../store/system-store.js';
import type { CallOutcome } from '../contracts/outcome.js';

/**
 * What a caller may do: `read` looks, `read_sensitive` reads caller records and transcripts,
 * `write` changes a receptionist or the instance, `admin` changes access. Enforcing scopes per
 * token is the surface layer's job (f6b-scopes-tokens); handlers only read `ctx.scopes`.
 */
export const OPERATION_SCOPES = ['read', 'read_sensitive', 'write', 'admin'] as const;
export type OperationScope = (typeof OPERATION_SCOPES)[number];

/** The surface a call came through. */
export type OperationVia = 'cli' | 'api' | 'mcp';

/** Something the instance home holds; `init` says which ones it created and which already existed. */
export type InitItem = 'home' | 'registry' | 'operator token' | 'receptionist';

export type InitResult =
  | { ok: true; home: HomePath; slug: Slug; created: readonly InitItem[]; existed: readonly InitItem[] }
  | { ok: false; reason: string };

export type CreateResult = { ok: true; slug: Slug; recovered: boolean } | { ok: false; reason: string };

/** A stored message as the operations read it (s1-call-records-ops). Caller fields are untrusted text. */
export interface StoredMessage {
  id: string;
  callId: string | null;
  contactId: string;
  callerName: string | null;
  callbackNumber: string | null;
  reason: string | null;
  note: string | null;
  summary: string;
  createdAt: string;
  readAt: string | null;
}

/** One stored call. `outcome` is the typed `CallOutcome`; `summary` and turn text are untrusted. */
export interface StoredCall {
  id: string;
  contactId: string;
  startedAt: string;
  endedAt: string;
  channelId: string;
  runtimeId: string;
  modelId: string;
  rulesHash: string;
  outcome: CallOutcome;
  counters: Record<string, number>;
  recordingState: 'on' | 'off' | 'stopped';
  transcriptStoppedAtTurn: number | null;
  summary: string | null;
  memory: string | null;
  messageId: string | null;
}

export interface StoredTurn {
  idx: number;
  role: 'party' | 'assistant' | 'operator';
  text: string;
}

/** One receptionist's calls and messages, read from its own database file only (D10). */
export interface CallRecordsAccess {
  listMessages(opts: { unreadOnly: boolean; limit: number }): Promise<StoredMessage[]>;
  getMessage(id: string): Promise<StoredMessage | undefined>;
  /** Sets `read_at` once and writes the `message_read` audit row in the same transaction; undefined when no such message. */
  markMessageRead(
    id: string,
    at: string,
    audit: { actor: AuditActor },
  ): Promise<{ readAt: string; changed: boolean } | undefined>;
  listCalls(opts: { limit: number }): Promise<StoredCall[]>;
  getCall(id: string): Promise<{ call: StoredCall; turns: StoredTurn[] } | undefined>;
}

export interface ReceptionistSummary {
  slug: Slug;
  brand: string;
  state: ReceptionistState;
}

/**
 * The core functions operation handlers call. Declared here and supplied by `core/` (f2-init-commands),
 * so a handler never imports `core/` and tests can pass stubs. Failures that name a fix come back as
 * `{ ok: false, reason }`; the reason must never hold a secret.
 */
export interface OperationServices {
  initInstance(home: HomePath, input: { slug: Slug; brand: string; blurb: string }): Promise<InitResult>;
  createReceptionist(home: HomePath, input: { slug: Slug; brand: string; blurb: string }): Promise<CreateResult>;
  listReceptionists(home: HomePath): Promise<ReceptionistSummary[]>;
  /** The calls and messages of one registered receptionist; fails with a fix when it cannot open. */
  callRecords(home: HomePath, slug: Slug): Promise<CallRecordsAccess>;
}

export interface OperationContext {
  readonly home: HomePath;
  readonly actor: AuditActor;
  readonly via: OperationVia;
  readonly services: OperationServices;
  /**
   * The scopes the caller's token holds. Absent for the CLI run by the operator, who holds every
   * scope. A handler uses it to withhold sensitive fields from an operation a `read` token may call.
   */
  readonly scopes?: readonly OperationScope[];
}

/** True when the caller may read sensitive fields (transcripts, caller records). */
export function maySeeSensitive(ctx: OperationContext): boolean {
  return ctx.scopes === undefined || ctx.scopes.includes('read_sensitive');
}

/**
 * An operation needing confirmation. `required` decides from the input whether this call needs it,
 * `describe` says what will happen (static wording plus validated input, never secret), and
 * `scriptable: false` means a script (`--yes`, an API or MCP call) cannot give it: a person must.
 */
export interface OperationConfirm<I> {
  required(input: I): boolean;
  describe(input: I): string;
  scriptable: boolean;
}

export interface Operation<I extends ZodTypeAny, O extends ZodTypeAny> {
  /** Dotted and unique, e.g. `receptionist.add`. */
  name: string;
  /** Static text, never built from data. */
  description: string;
  input: I;
  /** Never holds a secret value. An optional `next` string is the next command to run. */
  output: O;
  /** Never empty. Mutating operations need `write` or `admin`. */
  scopes: readonly OperationScope[];
  confirm?: OperationConfirm<z.infer<I>>;
  handler(ctx: OperationContext, input: z.infer<I>): Promise<z.infer<O>>;
}

// biome-ignore lint/suspicious/noExplicitAny: the registry holds operations of every input and output type.
export type AnyOperation = Operation<any, any>;

export interface InvokeOptions {
  /** True when the caller confirmed the action (typed confirmation, or `--yes` where scriptable). */
  confirmed?: boolean;
}

export interface OperationRegistry {
  readonly operations: readonly AnyOperation[];
  get(name: string): AnyOperation | undefined;
  /**
   * Parses `input` with the operation's schema, enforces its confirmation, runs the handler and
   * parses the result with the output schema, so nothing outside the declared output leaves.
   */
  invoke(ctx: OperationContext, name: string, input: unknown, opts?: InvokeOptions): Promise<unknown>;
}
