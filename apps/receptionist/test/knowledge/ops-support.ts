// Shared set-up for the knowledge and contacts operation tests (M5-K): a home with the receptionist
// `studio`, the adapter mechanism with a chosen memory adapter, the operations bound to the real
// knowledge service, and the `cardea` program for the CLI path.
import type { AdapterDescriptor, MemoryCapability } from '@cardea/conversation';
import { ADAPTERS } from '../../src/adapters/index.js';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../../src/adapters/memory/builtin/index.js';
import { createProgram } from '../../src/cli/program.js';
import { openKnowledge } from '../../src/core/knowledge.js';
import { type AdapterMechanism, createAdapterMechanism } from '../../src/core/main.js';
import type { KnowledgeAccess } from '../../src/knowledge/service.js';
import type { ConfirmedVia } from '../../src/log/audit.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices, OperationVia } from '../../src/operations/types.js';
import type { HomePath } from '../../src/store/slug.js';
import { slug } from '../store/fixtures.js';
import { homeWith } from '../support/adapter-home.js';

/** The test memory adapter that keeps no knowledge graph. */
export const NO_GRAPH_ID = 'memory.nograph';

/** A memory adapter that behaves like the built-in store but reports no knowledge graph. */
export const noGraphAdapter: AdapterDescriptor<'memory'> = {
  ...memoryBuiltin,
  id: NO_GRAPH_ID,
  title: 'Test memory without a graph',
  async create(scope, settings) {
    const inner = (await memoryBuiltin.create(scope, settings)) as MemoryCapability;
    // The capability is frozen, so the stub is a fresh object with every member but the graph.
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(inner) as (keyof MemoryCapability)[]) {
      const value = inner[key];
      copy[key] = typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(inner) : value;
    }
    delete copy.graph;
    copy.features = () => ({ ...inner.features(), graph: false });
    return copy as unknown as MemoryCapability;
  },
} as AdapterDescriptor<'memory'>;

export interface KnowledgeHome {
  home: HomePath;
  mechanism: AdapterMechanism;
  services: OperationServices;
  /** Calls an operation the way a surface would. */
  invoke(
    name: string,
    input: Record<string, unknown>,
    opts?: { via?: OperationVia; confirmedVia?: ConfirmedVia; confirmed?: boolean },
  ): Promise<unknown>;
  /** Opens the knowledge of `studio` directly, for checks the operations do not expose. */
  open(): Promise<KnowledgeAccess>;
  /** The public records a caller could hear, read from the receptionist's own built-in store. */
  publicIds(): Promise<string[]>;
  /** Runs `cardea <argv>` on this home, not at a terminal unless `opts` says so. */
  run(
    argv: string[],
    opts?: Pick<CliRuntime, 'confirm' | 'ask' | 'isTerminal'>,
  ): Promise<{ out: string; err: string; code: number }>;
}

export async function knowledgeHome(memoryAdapter: string = MEMORY_BUILTIN_ID): Promise<KnowledgeHome> {
  const home = await homeWith('studio');
  const mechanism = createAdapterMechanism({
    env: {},
    adapters: [...ADAPTERS, noGraphAdapter as AdapterDescriptor<string>],
    choose: (_scope, capability) =>
      capability === 'memory' ? { adapterId: memoryAdapter, settings: {}, revision: 1 } : null,
  });
  const services = {
    knowledge: (h: HomePath, s: Parameters<typeof openKnowledge>[2]) => openKnowledge(mechanism, h, s),
  } as unknown as OperationServices;
  return {
    home,
    mechanism,
    services,
    invoke: (name, input, opts = {}) =>
      operations.invoke(
        createOperationContext({
          home,
          via: opts.via ?? 'cli',
          services,
          ...(opts.confirmedVia ? { confirmedVia: opts.confirmedVia } : {}),
        }),
        name,
        input,
        { confirmed: opts.confirmed ?? false },
      ),
    open: () => openKnowledge(mechanism, home, slug('studio')),
    async publicIds() {
      const runtime = mechanism.open(home);
      try {
        const scope = await runtime.access.scopeFor(slug('studio'), memoryBuiltin);
        const builtin = (await memoryBuiltin.create(scope, {})) as MemoryCapability;
        return (await builtin.public().list()).map((entry) => entry.id).sort();
      } finally {
        await runtime.close();
      }
    },
    async run(argv, opts = {}) {
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      const program = createProgram({
        registry: operations,
        services,
        env: { CARDEA_HOME: home, CARDEA_TEST: '1' },
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (value) => {
          code = value;
        },
        isTerminal: false,
        ...opts,
      });
      await program.parseAsync(argv, { from: 'user' });
      return { out: out.join(''), err: err.join(''), code };
    },
  };
}

/** The operator at the terminal, having approved the change at the prompt. */
export const APPROVED = { via: 'cli', confirmedVia: 'prompt', confirmed: true } as const;
