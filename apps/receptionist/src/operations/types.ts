// The operations layer (D27, R0.18). Every operator action is one `Operation` in one registry; the CLI,
// the operator API and the MCP server (F6b) are thin surfaces over it. Operations live in the
// application, never in the engine.
import type { ZodTypeAny, z } from 'zod';
import type { HomePath } from '../home/resolve.js';
import type { AuditActor } from '../log/audit.js';
import type { ReceptionistState } from '../store/system-store.js';
import type { Slug } from '../store/slug.js';

/** What a caller may do: `read` looks, `write` changes a receptionist or the instance, `admin` changes access. */
export const OPERATION_SCOPES = ['read', 'write', 'admin'] as const;
export type OperationScope = (typeof OPERATION_SCOPES)[number];

/** The surface a call came through. */
export type OperationVia = 'cli' | 'api' | 'mcp';

/** Something the instance home holds; `init` says which ones it created and which already existed. */
export type InitItem = 'home' | 'registry' | 'operator token' | 'receptionist';

export type InitResult =
  | { ok: true; home: HomePath; slug: Slug; created: readonly InitItem[]; existed: readonly InitItem[] }
  | { ok: false; reason: string };

export type CreateResult = { ok: true; slug: Slug; recovered: boolean } | { ok: false; reason: string };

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
}

export interface OperationContext {
  readonly home: HomePath;
  readonly actor: AuditActor;
  readonly via: OperationVia;
  readonly services: OperationServices;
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
