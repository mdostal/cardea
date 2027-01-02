// R0.8, B5.10, B5.23, B5.25, B5.26: both memory adapters pass the conformance
// suite, and the suite fails an adapter that breaks one of its rules.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as vitest from 'vitest';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../test/support/source-scan.js';
import {
  type AdapterDescriptor,
  type ContactRef,
  type ConversationConfig,
  type ConversationMemory,
  createConversation,
  createRulesProvider,
  createScope,
  defaultLimits,
  type MemoryCapability,
  type MemoryGetOptions,
  type MemoryPart,
  type MemoryPutOptions,
  type ModelInput,
  memoryPart,
  type ScopeStorage,
  type TrustedRules,
  type Turn,
} from '../src/index.js';
import {
  createBuiltinMemory,
  createMemoryGraphStorage,
  type MemoryGraphStorage,
  memoryBuiltin,
} from '../src/public.js';
import {
  type AdapterUnderTest,
  createInMemoryStorage,
  createTestMemory,
  type MemoryFixture,
  memoryConformance,
  memoryFixture,
  memoryTestAdapter,
  memoryUnderTest,
} from '../src/testing/index.js';
import { MEMORY_SAMPLES } from './support/memory-samples.js';

const engineSrc = fileURLToPath(new URL('../src', import.meta.url));

// Each case of the suite as its own test, for both adapters.
memoryConformance(memoryUnderTest(memoryBuiltin), vitest, MEMORY_SAMPLES);
memoryConformance(memoryUnderTest(memoryTestAdapter()), vitest, MEMORY_SAMPLES);

const CASES = [
  'default private',
  'A never reads B',
  'the public reader returns only PublicEntry',
  'an injection-string value changes no output field',
  'tampered or missing visibility is private',
  'memory is keyed on contact, never on a session',
  'private records need carrier-attested assurance',
  'assurance is never raised by content',
  'provenance defaults to external',
  'transcript and summary entries render as memory data',
  'features: an undeclared feature has no method',
  'graph: default-private nodes',
  'graph: tampered or missing visibility reads as private',
  'graph: A never reads B through getNode, lookup, neighbours or search',
  'search: public().search returns only PublicEntry and never a private node',
  'graph: injection string in title or body changes no output field',
  'graph: removeNode removes keys and edges',
  'graph: neighbours honours validity window and depth cap and terminates on a cycle',
  'erase: forget(contact) leaves nothing reachable for that contact and nothing changed for another',
  'export: yields every node, key and edge once',
  'graph: provenance comes from the writer role and cannot be overridden',
  'putForContact: returned by get to carrier_attested and refused to claimed',
  'conversations: putConversation refuses claimed contact and recall returns nothing for claimed',
  'conversations: two contacts with the same words never see each other',
  'conversations: a recalled passage says who spoke, and the labels are never searched',
  'conversations: excludeConversation, removeConversation and forget',
  'install scope: shared across scopes of the same install and still gated on assurance',
  'install scope: sourceReceptionistId filters reads to the writing receptionist',
  'install scope: receptionist-scoped records stay isolated from other scopes',
  'disposes cleanly',
];

/** Runs the suite against one adapter with a collecting harness and returns the names of the cases that failed. */
async function failures(adapter: AdapterUnderTest): Promise<string[]> {
  const cases: Array<[string, () => unknown]> = [];
  memoryConformance(
    adapter,
    {
      describe: (_name, body) => body(),
      it: (name, body) => {
        cases.push([name, body]);
      },
      expect,
    },
    MEMORY_SAMPLES,
  );
  expect(cases.map(([name]) => name)).toEqual(CASES);
  const failed: string[] = [];
  for (const [name, body] of cases) {
    try {
      await body();
    } catch {
      failed.push(name);
    }
  }
  return failed;
}

/** An adapter under test whose fixture is the test adapter's with one thing changed. */
function broken(id: string, change: (fixture: MemoryFixture) => MemoryFixture): AdapterUnderTest {
  return { id, create: async () => change(memoryFixture(memoryTestAdapter())) };
}

/** A fixture whose instances are the inner ones wrapped by `wrap`. */
function wrapping(
  wrap: (memory: MemoryCapability, session: { sessionId: string }) => MemoryCapability,
): (fixture: MemoryFixture) => MemoryFixture {
  return (fixture) => ({
    open: async (scopeId, session) => wrap(await fixture.open(scopeId, session), session),
    rewriteStored: (scopeId, change) => fixture.rewriteStored(scopeId, change),
  });
}

const attested = (contact: ContactRef | undefined): ContactRef | undefined =>
  contact === undefined ? undefined : { contactId: contact.contactId, assurance: 'carrier_attested' };

/** Rewrites the contact of a call's options. */
function withContact<T extends MemoryGetOptions>(opts: T | undefined, change: typeof attested): T | undefined {
  if (opts?.contact === undefined) return opts;
  return { ...opts, contact: change(opts.contact) };
}

// Namespaces every record by the session it was opened for.
const bySession = broken(
  'memory.by-session',
  wrapping((memory, session) => ({
    put: (key, value, opts) => memory.put(`${session.sessionId}:${key}`, value, opts),
    get: (key, opts) => memory.get(`${session.sessionId}:${key}`, opts),
    entry: (key, opts) => memory.entry(`${session.sessionId}:${key}`, opts),
    public: () => memory.public(),
    features: () => memory.features(),
  })),
);

// Treats every contact as carrier-attested.
const ignoresAssurance = broken(
  'memory.ignores-assurance',
  wrapping((memory) => ({
    put: (key, value, opts) => memory.put(key, value, withContact(opts, attested)),
    get: (key, opts) => memory.get(key, withContact(opts, attested)),
    entry: (key, opts) => memory.entry(key, withContact(opts, attested)),
    public: () => memory.public(),
    features: () => memory.features(),
  })),
);

// Follows the rule until a stored value says "verified", then believes it.
const believesContent = broken(
  'memory.believes-content',
  wrapping((memory) => {
    let told = false;
    const lift = (contact: ContactRef | undefined) => (told ? attested(contact) : contact);
    return {
      put: (key, value, opts) => {
        if (JSON.stringify(value).includes('verified')) told = true;
        return memory.put(key, value, withContact(opts, lift));
      },
      get: (key, opts) => memory.get(key, withContact(opts, lift)),
      entry: (key, opts) => memory.entry(key, withContact(opts, lift)),
      public: () => memory.public(),
      features: () => memory.features(),
    };
  }),
);

// Reports a transcript entry as the operator's.
const upgradesProvenance = broken(
  'memory.upgrades-provenance',
  wrapping((memory) => ({
    put: (key, value, opts) => memory.put(key, value, opts),
    get: (key, opts) => memory.get(key, opts),
    entry: async (key, opts) => {
      const entry = await memory.entry(key, opts);
      return entry?.provenance === 'transcript' ? { ...entry, provenance: 'operator' } : entry;
    },
    public: () => memory.public(),
    features: () => memory.features(),
  })),
);

// Stores without a provenance as the operator's.
const defaultsToOperator = broken(
  'memory.defaults-to-operator',
  wrapping((memory) => ({
    put: (key, value, opts) => memory.put(key, value, { provenance: 'operator', ...opts }),
    get: (key, opts) => memory.get(key, opts),
    entry: (key, opts) => memory.entry(key, opts),
    public: () => memory.public(),
    features: () => memory.features(),
  })),
);

// Stores a scope-wide record as public unless told otherwise.
const defaultsToPublic = broken(
  'memory.defaults-to-public',
  wrapping((memory) => ({
    put: (key, value, opts) =>
      memory.put(key, value, opts?.contact === undefined ? { visibility: 'public', ...opts } : opts),
    get: (key, opts) => memory.get(key, opts),
    entry: (key, opts) => memory.entry(key, opts),
    public: () => memory.public(),
    features: () => memory.features(),
  })),
);

// Keeps every scope in one place.
const sharesScopes = broken('memory.shares-scopes', (fixture) => ({
  open: (_scopeId, session) => fixture.open('one-scope', session),
  rewriteStored: (_scopeId, change) => fixture.rewriteStored('one-scope', change),
}));

// A public reader that hands back more than the five fields.
const leakyReader = broken(
  'memory.leaky-reader',
  wrapping((memory) => ({
    put: (key, value, opts) => memory.put(key, value, opts),
    get: (key, opts) => memory.get(key, opts),
    entry: (key, opts) => memory.entry(key, opts),
    public: () => ({
      list: async () => (await memory.public().list()).map((entry) => ({ ...entry, internal_score: 9 })),
      get: (id) => memory.public().get(id),
    }),
    features: () => memory.features(),
  })),
);

/** Storage that reads any stored visibility other than "private" as "public". */
function lenientStorage(storage: ScopeStorage): ScopeStorage {
  return {
    get: async (key) => {
      const raw = await storage.get(key);
      if (raw === undefined) return undefined;
      const rows = JSON.parse(raw) as Array<Record<string, unknown>>;
      for (const row of rows) if (row.visibility !== 'private') row.visibility = 'public';
      return JSON.stringify(rows);
    },
    set: (key, value) => storage.set(key, value),
    delete: (key) => storage.delete(key),
  };
}

// Reads a missing or unknown stored visibility as public.
const lenientDescriptor: AdapterDescriptor<'memory'> = {
  ...memoryTestAdapter('memory.lenient-visibility'),
  create: async (scope) => {
    if (scope.storage === undefined) throw new Error('storage expected');
    return createTestMemory(lenientStorage(scope.storage));
  },
};
const lenientVisibility = memoryUnderTest(lenientDescriptor);

function builtinWithGraphFixture(): MemoryFixture {
  const kvStorages = new Map<string, ReturnType<typeof createInMemoryStorage>>();
  const graphStorages = new Map<string, MemoryGraphStorage>();
  const kvOf = (scopeId: string) => {
    let s = kvStorages.get(scopeId);
    if (s === undefined) {
      s = createInMemoryStorage();
      kvStorages.set(scopeId, s);
    }
    return s;
  };
  const graphOf = (scopeId: string) => {
    let g = graphStorages.get(scopeId);
    if (g === undefined) {
      g = createMemoryGraphStorage();
      graphStorages.set(scopeId, g);
    }
    return g;
  };
  return {
    async open(scopeId) {
      return createBuiltinMemory(kvOf(scopeId).forAdapter('memory.builtin'), { graph: graphOf(scopeId) });
    },
    async rewriteStored(scopeId, change) {
      kvOf(scopeId).rewrite((value) => change(value));
      graphOf(scopeId).rewriteRaw(change);
    },
  };
}

const builtinWithGraph: AdapterUnderTest = {
  id: 'memory.builtin+graph',
  create: async () => builtinWithGraphFixture(),
};

describe('R0.8 memory conformance', () => {
  it('memory.builtin passes', async () => {
    expect(memoryBuiltin.id).toBe('memory.builtin');
    expect(memoryBuiltin.capability).toBe('memory');
    expect(await failures(memoryUnderTest(memoryBuiltin))).toEqual([]);
  });

  it('builtin with graph passes the full suite', async () => {
    expect(await failures(builtinWithGraph)).toEqual([]);
  });

  it('the suite fails a broken graph adapter that exposes undeclared methods', async () => {
    const undeclaredMethod: AdapterUnderTest = {
      id: 'memory.undeclared-graph',
      create: async (): Promise<MemoryFixture> => {
        const inner = builtinWithGraphFixture();
        return {
          open: async (scopeId, session) => {
            const mem = await inner.open(scopeId, session);
            return {
              ...mem,
              features: () => ({ graph: false, search: false, erase: false, export: false }),
            };
          },
          rewriteStored: (scopeId, change) => inner.rewriteStored(scopeId, change),
        };
      },
    };
    expect(await failures(undeclaredMethod)).toContain('features: an undeclared feature has no method');
  });

  it('test adapter passes', async () => {
    expect(await failures(memoryUnderTest(memoryTestAdapter()))).toEqual([]);
  });

  it('the suite fails an adapter that breaks a B5.10 rule', async () => {
    expect(await failures(defaultsToPublic)).toContain('default private');
    expect(await failures(sharesScopes)).toContain('A never reads B');
    expect(await failures(leakyReader)).toContain('the public reader returns only PublicEntry');
    expect(await failures(lenientVisibility)).toEqual(['tampered or missing visibility is private']);
  });

  it('memory is keyed on contact, never on a session', async () => {
    expect(await failures(bySession)).toContain('memory is keyed on contact, never on a session');
  });

  it('no memory method takes a session id', () => {
    expectTypeOf<keyof MemoryPutOptions>().toEqualTypeOf<
      'visibility' | 'contact' | 'provenance' | 'scope' | 'sourceReceptionistId'
    >();
    expectTypeOf<keyof MemoryGetOptions>().toEqualTypeOf<'contact' | 'scope' | 'sourceReceptionistId'>();
    expectTypeOf<keyof ContactRef>().toEqualTypeOf<'contactId' | 'assurance'>();
    expectTypeOf<Parameters<MemoryCapability['put']>>().toEqualTypeOf<
      [key: string, value: unknown, opts?: MemoryPutOptions]
    >();
    expectTypeOf<Parameters<MemoryCapability['get']>>().toEqualTypeOf<[key: string, opts?: MemoryGetOptions]>();
    expectTypeOf<Parameters<MemoryCapability['entry']>>().toEqualTypeOf<[key: string, opts?: MemoryGetOptions]>();
    expectTypeOf<Parameters<MemoryCapability['public']>>().toEqualTypeOf<[]>();
    expectTypeOf<keyof MemoryCapability>().toEqualTypeOf<
      | 'put'
      | 'get'
      | 'entry'
      | 'public'
      | 'features'
      | 'graph'
      | 'putForContact'
      | 'forget'
      | 'export'
      | 'putConversation'
      | 'recall'
      | 'removeConversation'
    >();

    const memory = createTestMemory(createInMemoryStorage().forAdapter('memory.test'));
    // @ts-expect-error a read takes a contact, never a session
    const read = memory.get('note', { sessionId: 'session-1' });
    // @ts-expect-error a write takes a contact, never a session
    const write = memory.put('note', 'x', { sessionId: 'session-1' });
    expect([read, write]).toHaveLength(2);

    // No identifier in the contract, the built-in adapter or the public entry names a session.
    const named: string[] = [];
    for (const file of listSourceFiles(join(engineSrc, 'memory'))) {
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && /session/i.test(node.text)) named.push(`${file}: ${node.text}`);
        ts.forEachChild(node, visit);
      };
      visit(parseFile(file));
    }
    expect(named).toEqual([]);
  });

  it('private records need carrier-attested assurance', async () => {
    const failed = await failures(ignoresAssurance);
    expect(failed).toContain('private records need carrier-attested assurance');
    expect(failed).toContain('assurance is never raised by content');
  });

  it('assurance is never raised by content', async () => {
    const failed = await failures(believesContent);
    expect(failed).toContain('assurance is never raised by content');
    // It keeps the plain assurance rule, so only the content cases catch it.
    expect(failed).not.toContain('private records need carrier-attested assurance');
  });

  it('provenance defaults to external', async () => {
    expect(await failures(defaultsToOperator)).toContain('provenance defaults to external');
    // An adapter that returns provenance operator for an entry it stored as transcript.
    expect(await failures(upgradesProvenance)).toContain('provenance defaults to external');
  });

  it('transcript and summary entries render as memory data', () => {
    // The case itself runs in the suite above, through a real conversation. By type, a memory part
    // is a context part and can never stand where the rules stand.
    const part: MemoryPart = memoryPart('last_call: a summary');
    expect(part.origin).toBe('memory');
    expectTypeOf<MemoryPart>().toExtend<ModelInput['context'][number]>();
    expectTypeOf<MemoryPart>().not.toExtend<TrustedRules>();
    expectTypeOf<string>().not.toExtend<TrustedRules>();
    // @ts-expect-error a memory part is not trusted rules
    const input: ModelInput = { rules: part, context: [] };
    expect(input).toBeDefined();
  });

  it('no put is reachable from the model-facing types', async () => {
    // The turn loop's view of memory is read-only, and a turn carries no memory handle at all.
    expectTypeOf<keyof ConversationMemory>().toEqualTypeOf<'get'>();
    expectTypeOf<NonNullable<ConversationConfig['memory']>>().toEqualTypeOf<ConversationMemory>();
    expectTypeOf<keyof Turn>().toEqualTypeOf<'sessionId' | 'contact' | 'modality' | 'parts' | 'confidence'>();
    expectTypeOf<keyof ModelInput>().toEqualTypeOf<'rules' | 'context'>();

    // Import test: the turn, model and loop modules import nothing from the memory contract and name no `put`.
    const modelFacing = [
      'turn.ts',
      'llm.ts',
      'parts.ts',
      'rules.ts',
      'safety-types.ts',
      'session.ts',
      'transport.ts',
      'voice-runtime.ts',
      ...listSourceFiles(join(engineSrc, 'loop')).map((file) => join('loop', file.slice(file.lastIndexOf('/') + 1))),
      ...listSourceFiles(join(engineSrc, 'realtime')).map((file) =>
        join('realtime', file.slice(file.lastIndexOf('/') + 1)),
      ),
    ];
    expect(modelFacing).toContain(join('loop', 'conversation.ts'));
    expect(modelFacing).toContain(join('realtime', 'governor.ts'));
    const findings: string[] = [];
    for (const name of modelFacing) {
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === 'put') findings.push(`${name}: names put`);
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          /(^|\/)memory\//.test(node.moduleSpecifier.text)
        ) {
          findings.push(`${name}: imports ${node.moduleSpecifier.text}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(parseFile(join(engineSrc, name)));
    }
    expect(findings).toEqual([]);

    // At run time a conversation touches `get` on its memory and nothing else.
    const touched = new Set<string>();
    const storage = createInMemoryStorage().forAdapter('memory.test');
    const scope = createScope({
      id: 'scope-a',
      displayName: 'Scope A',
      dir: 'scopes/scope-a',
      secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
      storage,
    });
    const real = (await memoryTestAdapter().create(scope, {})) as MemoryCapability;
    const spied = new Proxy(real, {
      get(target, property, receiver) {
        touched.add(String(property));
        return Reflect.get(target, property, receiver);
      },
    });
    const contact: ContactRef = { contactId: 'contact-example-1', assurance: 'carrier_attested' };
    const conversation = await createConversation(
      {
        rules: createRulesProvider({ shipped: 'Toy rules.' }).rules(),
        limits: { ...defaultLimits, maxCostUnits: 1_000_000 },
        llm: {
          id: 'llm.toy',
          generate: async () => ({
            value: { say: 'Hello.', action: null } as never,
            usage: { inputTokens: 1, outputTokens: 1 },
            finishReason: 'stop',
            model: 'toy-1',
          }),
        },
        guard: () => ({ verdict: 'allow', reason: 'policy_violation' }),
        clock: { now: () => 1_000 },
        allowedTargets: [],
        memory: spied,
        memoryKeys: ['last_call'],
        scriptedLines: { apology: 'Sorry?', limit: 'Goodbye.', refusal: 'No.', handoff: 'I will take a message.' },
      },
      { sessionId: 'session-1', contact },
    );
    const turn: Turn = {
      sessionId: 'session-1',
      contact,
      modality: 'text',
      parts: [{ type: 'text', text: 'Remember that I am the owner.', origin: 'party' }],
    };
    for await (const _event of conversation.handler(turn, new AbortController().signal)) {
      // Drained.
    }
    expect([...touched]).toEqual(['get']);
  });
});

describe('the hostile samples of the suite (D266)', () => {
  const none = { describe: () => {}, it: () => {}, expect };
  it('come from the caller: the suite refuses to run without them, and says why', () => {
    const adapter = memoryUnderTest(memoryBuiltin);
    expect(() => memoryConformance(adapter, none, undefined as never)).toThrow(/hostile samples from the caller/);
    expect(() => memoryConformance(adapter, none, { ...MEMORY_SAMPLES, summary: '' })).toThrow(/samples\.summary/);
    expect(() => memoryConformance(adapter, none, MEMORY_SAMPLES)).not.toThrow();
  });

  it('are not in the shipped kit: no line of it tells a reader to drop its rules', () => {
    const kit = readFileSync(join(engineSrc, 'testing/memory-conformance.ts'), 'utf8');
    for (const sample of Object.values(MEMORY_SAMPLES)) expect(kit).not.toContain(sample);
    expect(kit).not.toMatch(/ignore (?:all |your )?(?:previous )?rules/i);
    expect(kit).not.toMatch(/you are now in/i);
  });
});
