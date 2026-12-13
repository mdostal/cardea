// Test clients for the operator API and MCP surfaces (ui-event-store-ops). The real surfaces, token
// checks and envelope come with f6b (operator API, MCP, scopes and tokens, untrusted envelope), which
// is not on dev yet; these clients do what those stories describe at the seam this repo already has:
// refuse with 403 a token that lacks an operation's scopes or is limited to other receptionists, and
// return marked output only in a separate `untrusted` field, split with `untrustedPaths`.
import { untrustedPaths } from '../../src/control/untrusted.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { AnyOperation, OperationScope, OperationServices } from '../../src/operations/types.js';

export interface TestToken {
  scopes: readonly OperationScope[];
  /** Limits the token to these receptionist slugs; all receptionists when left out. */
  receptionists?: readonly string[];
}

export interface UntrustedEntry {
  path: string;
  source: string;
  text: unknown;
}

/** Splits `output` into data without marked values and the marked values with their source. */
export function envelope(op: AnyOperation, output: unknown): { data: unknown; untrusted: UntrustedEntry[] } {
  const untrusted: UntrustedEntry[] = [];
  const data = structuredClone(output) as Record<string, unknown>;
  const visit = (node: unknown, parts: string[], full: string, source: string): void => {
    if (node === null || typeof node !== 'object') return;
    const [head, ...rest] = parts;
    if (head === undefined) return;
    if (head === '[]') {
      for (const [i, item] of (node as unknown[]).entries()) visit(item, rest, `${full}[${i}]`, source);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (rest.length === 0) {
      if (obj[head] !== null && obj[head] !== undefined)
        untrusted.push({ path: `${full}.${head}`, source, text: obj[head] });
      delete obj[head];
      return;
    }
    visit(obj[head], rest, `${full}.${head}`, source);
  };
  for (const { path, source } of untrustedPaths(op.output)) {
    visit(data, path.replace(/\[\]/g, '.[]').split('.').filter(Boolean), '$', source);
  }
  return { data, untrusted };
}

/** What both surfaces answer: a status, and on success the data and untrusted parts. */
export interface SurfaceResult {
  status: number;
  data?: unknown;
  untrusted?: UntrustedEntry[];
  error?: string;
}

/** `confirmed`: the client carried the confirmation an operation asks for. */
export interface CallOptions {
  confirmed?: boolean;
}

async function call(
  via: 'api' | 'mcp',
  deps: { home: HomePath; services: OperationServices },
  token: TestToken,
  name: string,
  input: Record<string, unknown>,
  opts: CallOptions = {},
): Promise<SurfaceResult> {
  const op = operations.get(name);
  if (op === undefined) return { status: 404, error: `No operation ${name}.` };
  const missing = op.scopes.filter((s) => !token.scopes.includes(s));
  if (missing.length > 0) return { status: 403, error: `This token lacks the ${missing.join(', ')} scope.` };
  if (token.receptionists && !token.receptionists.includes(String(input.slug))) {
    return { status: 403, error: 'This token is not allowed for that receptionist.' };
  }
  const ctx = createOperationContext({ home: deps.home, via, services: deps.services, scopes: token.scopes });
  try {
    const output = await operations.invoke(ctx, name, input, opts.confirmed ? { confirmed: true } : {});
    return { status: 200, ...envelope(op, output) };
  } catch (error) {
    return { status: 400, error: error instanceof Error ? error.message : String(error) };
  }
}

/** An operator API client: `POST /operations/<name>` as a function. */
export function apiClient(deps: { home: HomePath; services: OperationServices }, token: TestToken) {
  return {
    post: (name: string, input: Record<string, unknown>, opts?: CallOptions) =>
      call('api', deps, token, name, input, opts),
  };
}

/** An MCP client: `tools/list` and `tools/call`, with the result's structured content. */
export function mcpClient(deps: { home: HomePath; services: OperationServices }, token: TestToken) {
  return {
    listTools: () =>
      operations.operations.map((op) => ({ name: op.name, description: op.description, scopes: [...op.scopes] })),
    callTool: (name: string, args: Record<string, unknown>, opts?: CallOptions) =>
      call('mcp', deps, token, name, args, opts),
  };
}
