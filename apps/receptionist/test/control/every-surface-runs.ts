// PANT-2787: the parity test invokes every operation on the services of each process that serves it,
// so an operation that is registered on a surface but can never run there fails it. The CLI and the
// stdio MCP are one process with the services of `cliWiring`; every service it holds is replaced by a
// stub that refuses, so no handler reaches a provider, a carrier or another process.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import type { HomePath } from '../../src/home/resolve.js';
import { ServiceOnlyError } from '../../src/operations/registry.js';
import type { Operation, OperationServices } from '../../src/operations/types.js';
import { testHomeRoot } from '../support/test-home.js';

/** What a stubbed service throws: an ordinary failure, as when the home has nothing set up. */
export class StubbedService extends Error {}

/** Words an operation uses when this process can never do it. */
const NEVER_HERE = /runs none|holds no|can only be [a-z]+ (from|in) the running/i;

// Any property is another stub, and calling one throws; `then` is absent so a stub is never awaited as a promise.
function stub(path: string): unknown {
  return new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' || typeof key === 'symbol' ? undefined : stub(`${path}.${String(key)}`)),
    apply: () => {
      throw new StubbedService(`parity stub: ${path}`);
    },
  });
}

/**
 * The services of `real` with each one present replaced by a stub, and the ones absent still absent.
 * `inService` answers as a running service that refuses, so a forwarded control reaches it.
 */
export function stubbedServices(real: OperationServices): OperationServices {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(real)) out[key] = stub(key);
  if ('inService' in real) {
    out.inService = async () => ({ ok: false, reason: 'not_live: the parity stub has no call with that id' });
  }
  return out as unknown as OperationServices;
}

// Values of the forms operation inputs ask for, tried in order for a string field.
const STRING_TRIES = [
  'studio',
  'call-1',
  'sample',
  'a',
  'US',
  'secrets.local',
  'channel.example',
  'ui_0123456789abcdef',
  '2026-01-01',
  '2026-01-01T09:00:00Z',
  'https://example.com',
  'a@example.com',
  '+15555550100',
  '00000000-0000-4000-8000-000000000000',
];

// biome-ignore lint/suspicious/noExplicitAny: walks the zod 4 definition of any schema.
type Def = any;

/** A value `schema` accepts where one is easy to find; the handler is called with it either way. */
export function sampleOf(schema: z.ZodTypeAny): unknown {
  const def: Def = (schema as Def)._zod.def;
  const accepts = (value: unknown) => schema.safeParse(value).success;
  switch (def.type) {
    case 'string':
    case 'template_literal':
      return STRING_TRIES.find(accepts) ?? 'sample';
    case 'number':
    case 'int':
      return [1, 0, 10, 100, 1000].find(accepts) ?? 1;
    case 'boolean':
      return false;
    case 'bigint':
      return 1n;
    case 'date':
      return new Date(0);
    case 'enum':
      return Object.values(def.entries)[0];
    case 'literal':
      return def.values[0];
    case 'null':
      return null;
    case 'optional':
    case 'nullable':
    case 'readonly':
    case 'catch':
    case 'nonoptional':
      return sampleOf(def.innerType);
    case 'default':
    case 'prefault':
      return sampleOf(def.innerType);
    case 'object': {
      // The required fields first; a rule such as "exactly one of these" may want one optional field more.
      const fields = Object.entries(def.shape as Record<string, z.ZodTypeAny>);
      const optional = (field: z.ZodTypeAny) => (field as Def)._zod.def.type === 'optional';
      const value = Object.fromEntries(fields.filter(([, f]) => !optional(f)).map(([k, f]) => [k, sampleOf(f)]));
      const tries = [value, ...fields.filter(([, f]) => optional(f)).map(([k, f]) => ({ ...value, [k]: sampleOf(f) }))];
      return tries.find(accepts) ?? value;
    }
    case 'array':
      return accepts([]) ? [] : [sampleOf(def.element)];
    case 'tuple':
      return def.items.map(sampleOf);
    case 'record':
      return {};
    case 'union':
      return def.options.map(sampleOf).find(accepts) ?? sampleOf(def.options[0]);
    case 'intersection':
      return { ...(sampleOf(def.left) as object), ...(sampleOf(def.right) as object) };
    case 'pipe':
      return sampleOf(def.in);
    case 'lazy':
      return sampleOf(def.getter());
    default:
      return undefined;
  }
}

export interface NeverRuns {
  operation: string;
  message: string;
}

/** A scratch home with nothing set up, for invoking every operation. */
export function scratchHome(): HomePath {
  return mkdtempSync(join(testHomeRoot(), 'parity-')) as HomePath;
}

/**
 * Invokes each of `ops` with `services` and returns those that say this process can never run them.
 * Any other failure is an ordinary one (nothing set up, no such call) and is not counted.
 */
export async function neverRunsHere(
  ops: readonly Operation<z.ZodTypeAny, z.ZodTypeAny>[],
  services: OperationServices,
  home: HomePath,
  via: 'cli' | 'mcp',
): Promise<NeverRuns[]> {
  const found: NeverRuns[] = [];
  for (const op of ops) {
    const sample = sampleOf(op.input);
    const parsed = op.input.safeParse(sample);
    const input = parsed.success ? parsed.data : sample;
    try {
      await Promise.race([
        op.handler({ home, actor: 'operator', via, services }, input),
        new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof ServiceOnlyError || NEVER_HERE.test(message)) found.push({ operation: op.name, message });
    }
  }
  return found;
}
