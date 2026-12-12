import * as vitest from 'vitest';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  Answers,
  DoctorContext,
  DoctorFinding,
  Scope,
  ScopedSecrets,
  ScopeStorage,
  WizardField,
  WizardStep,
} from '../src/index.js';
import {
  type AdapterUnderTest,
  type DrainingInstance,
  defineConformance,
  drainingAdapter,
  failingAdapter,
  type Harness,
  testScope,
  toyAdapter,
} from '../src/testing/index.js';

describe('engine conformance', () => {
  it('shared types are exported from the engine', async () => {
    const field: WizardField = { name: 'api_key', label: 'API key', kind: 'secret', required: true };
    const step: WizardStep = {
      id: 'toy',
      title: 'Toy adapter',
      fields: [field, { name: 'mode', label: 'Mode', kind: 'choice', required: false, choices: ['a', 'b'] }],
      when: (answers) => answers.enabled === true,
      check: (answers) => (answers.mode === 'c' ? 'unknown mode' : undefined),
    };
    const answers: Answers = { enabled: true, mode: 'a' };
    expect(step.when?.(answers)).toBe(true);
    expect(step.check?.({ mode: 'c' })).toBe('unknown mode');

    const ctx: DoctorContext = Object.freeze({
      scopeId: 'r1',
      displayName: 'Front desk',
      dir: '/opt/cardea/r1/adapters/toy.a',
      hasSecret: async (name: string) => name === 'api_key',
      env: () => undefined,
    });
    const findings: DoctorFinding[] = [
      { level: 'ok', message: 'api_key is set' },
      { level: 'fail', message: 'not reachable', fix: 'check the network' },
    ];
    expect(await ctx.hasSecret('api_key')).toBe(true);
    expect(findings.map((finding) => finding.level)).toEqual(['ok', 'fail']);

    // The doctor's view of a receptionist offers no enumeration, registry or other scope.
    expectTypeOf<keyof DoctorContext>().toEqualTypeOf<'scopeId' | 'displayName' | 'dir' | 'hasSecret' | 'env'>();
  });

  it('scope handles expose no registry, resolver or enumeration', () => {
    expectTypeOf<keyof Scope>().toEqualTypeOf<'id' | 'displayName' | 'secrets' | 'dir' | 'storage'>();
    expectTypeOf<keyof ScopedSecrets>().toEqualTypeOf<'get' | 'set' | 'delete'>();
    expectTypeOf<keyof ScopeStorage>().toEqualTypeOf<'get' | 'set' | 'delete'>();
  });
});

/** Wraps a test-only descriptor as an adapter under test, created in its own test scope. */
function underTest(descriptor: {
  id: string;
  create(scope: Scope, settings: unknown): Promise<unknown>;
}): AdapterUnderTest {
  return { id: descriptor.id, create: () => descriptor.create(testScope('r1', descriptor.id), {}) };
}

interface RecordedSuite {
  name: string;
  tests: Array<{ name: string; fn: () => unknown }>;
  children: RecordedSuite[];
}

/** A harness stand-in that records the describe tree, then runs it and reports which describe each failure sits in. */
function recordingHarness() {
  const root: RecordedSuite = { name: '', tests: [], children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1] as RecordedSuite;
  const harness = {
    describe(name: string, fn: () => void) {
      const child: RecordedSuite = { name, tests: [], children: [] };
      top().children.push(child);
      stack.push(child);
      try {
        fn();
      } finally {
        stack.pop();
      }
    },
    it(name: string, fn: () => unknown) {
      top().tests.push({ name, fn });
    },
    expect: (value: unknown) => ({
      toBe(expected: unknown) {
        if (value !== expected) throw new Error(`expected ${String(value)} to be ${String(expected)}`);
      },
    }),
  };
  const run = async (suite: RecordedSuite = root, path: string[] = []) => {
    const results: Array<{ describe: string; test: string; error?: string }> = [];
    for (const test of suite.tests) {
      try {
        await test.fn();
        results.push({ describe: path.join(' > '), test: test.name });
      } catch (error) {
        results.push({ describe: path.join(' > '), test: test.name, error: (error as Error).message });
      }
    }
    for (const child of suite.children) results.push(...(await run(child, [...path, child.name])));
    return results;
  };
  return { harness, root, run };
}

describe('defineConformance', () => {
  it('one suite runs against three adapters', async () => {
    const { harness, root, run } = recordingHarness();
    // The run log the metric conformance.adapters_run_per_suite is read from.
    const runLog: string[] = [];
    const draining: DrainingInstance[] = [];
    const adapterDisposed: string[] = [];

    const conformance = defineConformance('toy', (adapter, h: Harness<typeof harness.expect>) => {
      h.it('creates an instance of its own adapter', async () => {
        const instance = (await adapter()) as { adapterId?: string; scopeId: string };
        runLog.push(instance.adapterId ?? 'toy.draining');
        h.expect(instance.scopeId).toBe('r1');
      });
      h.it('gets a fresh instance on every call', async () => {
        const first = await adapter();
        const second = await adapter();
        h.expect(first === second).toBe(false);
      });
    });

    const adapters: AdapterUnderTest[] = [
      underTest(toyAdapter('toy.plain')),
      underTest(failingAdapter('toy.failing', 'toy service refused')),
      {
        ...underTest(drainingAdapter('toy.draining')),
        create: async () => {
          const instance = (await drainingAdapter('toy.draining').create(
            testScope('r1', 'toy.draining'),
            {},
          )) as DrainingInstance;
          draining.push(instance);
          return instance;
        },
        dispose: async () => {
          adapterDisposed.push('toy.draining');
        },
      },
    ];
    for (const adapter of adapters) conformance(adapter, harness);

    // One describe per adapter, named after the capability and the adapter, each holding the one suite.
    expect(root.children.map((suite) => suite.name)).toEqual([
      'toy conformance: toy.plain',
      'toy conformance: toy.failing',
      'toy conformance: toy.draining',
    ]);
    for (const suite of root.children) {
      expect(suite.tests.map((test) => test.name)).toEqual([
        'creates an instance of its own adapter',
        'gets a fresh instance on every call',
        'disposes cleanly',
      ]);
    }

    const results = await run();
    expect(results.filter((result) => result.error)).toEqual([
      {
        describe: 'toy conformance: toy.failing',
        test: 'creates an instance of its own adapter',
        error: 'toy service refused',
      },
      {
        describe: 'toy conformance: toy.failing',
        test: 'gets a fresh instance on every call',
        error: 'toy service refused',
      },
    ]);
    // The suite ran against all three adapters; the failing one never got an instance, so it logged nothing.
    expect(new Set(results.map((result) => result.describe)).size).toBe(3);
    expect(runLog).toEqual(['toy.plain', 'toy.draining']);

    // Every instance a test created was disposed when its test ended, and the adapter's own teardown ran once.
    expect(draining).toHaveLength(3);
    expect(draining.every((instance) => instance.disposed)).toBe(true);
    expect(adapterDisposed).toEqual(['toy.draining']);
  });

  it('a failing dispose fails its own test and still disposes the other instances', async () => {
    const { harness, run } = recordingHarness();
    const disposed: string[] = [];
    const instance = (name: string, fails = false) => ({
      dispose: async () => {
        disposed.push(name);
        if (fails) throw new Error(`${name} would not dispose`);
      },
    });
    let made = 0;
    const conformance = defineConformance('toy', (adapter, h) => {
      h.it('makes two instances', async () => {
        await adapter();
        await adapter();
      });
    });
    conformance({ id: 'toy.leaky', create: async () => instance(`i${++made}`, made === 2) }, harness);
    conformance({ id: 'toy.clean', create: async () => instance(`i${++made}`) }, harness);

    expect((await run()).filter((result) => result.error)).toEqual([
      { describe: 'toy conformance: toy.leaky', test: 'makes two instances', error: 'i2 would not dispose' },
    ]);
    // Reverse creation order, and the failure did not stop i1 from being disposed.
    expect(disposed).toEqual(['i2', 'i1', 'i4', 'i3']);
  });

  it('the factory refuses to create an instance outside a test', async () => {
    const { harness } = recordingHarness();
    let outside: Promise<unknown> | undefined;
    defineConformance('toy', (adapter) => {
      outside = adapter();
    })(underTest(toyAdapter('toy.plain')), harness);
    await expect(outside).rejects.toThrow('toy conformance: call adapter() inside a test');
  });

  it('a vitest module satisfies the harness', () => {
    expectTypeOf(vitest).toExtend<Harness>();
    expectTypeOf(vitest).toExtend<Harness<typeof vitest.expect>>();
  });
});

// The one suite, run for real by vitest against two passing adapters.
const realConformance = defineConformance('toy', (adapter, h: Harness<typeof vitest.expect>) => {
  h.it('creates an instance in its scope', async () => {
    h.expect(await adapter()).toMatchObject({ scopeId: 'r1' });
  });
  h.describe('nested', () => {
    h.it('tracks instances in a nested describe', async () => {
      h.expect(await adapter()).toMatchObject({ scopeId: 'r1' });
    });
  });
});
for (const descriptor of [toyAdapter('toy.plain'), drainingAdapter('toy.draining')]) {
  realConformance(underTest(descriptor), vitest);
}
