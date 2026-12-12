import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AdapterDescriptor,
  createDoctorContext,
  createRegistry,
  createResolver,
  createScope,
  type DoctorContext,
  type Scope,
} from '../src/index.js';
import { spySecrets, toyAdapter } from '../src/testing/index.js';

const FORBIDDEN = [
  'registry',
  'resolver',
  'list',
  'keys',
  'entries',
  'all',
  'scopes',
  'capabilities',
  'adapters',
  'get',
];

function ownKeys(value: object): string[] {
  return Reflect.ownKeys(value).map(String).sort();
}

/** Everything reachable from a handle by own keys and prototype chain, as names. */
function reachableNames(value: unknown, seen = new Set<unknown>()): string[] {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return [];
  seen.add(value);
  const names: string[] = [];
  for (const key of Reflect.ownKeys(value as object)) {
    names.push(String(key));
    if (typeof value === 'object') names.push(...reachableNames((value as Record<PropertyKey, unknown>)[key], seen));
  }
  return names;
}

describe('handle exposure (B4.4)', () => {
  it('scope and doctor context expose nothing else', async () => {
    const backing = Object.assign(spySecrets({ API_KEY: 'k' }), { otherScope: 'r2', registry: 'leak' });
    const scope = createScope({
      id: 'r1',
      displayName: 'Front desk',
      dir: 'scopes/r1/adapters/toy.a',
      secrets: backing,
      storage: { get: async () => undefined, set: async () => {}, delete: async () => {} },
    });
    expect(ownKeys(scope)).toEqual(['dir', 'displayName', 'id', 'secrets', 'storage']);
    expect(ownKeys(scope.secrets)).toEqual(['delete', 'get', 'set']);
    expect(ownKeys(scope.storage as object)).toEqual(['delete', 'get', 'set']);
    for (const handle of [scope, scope.secrets, scope.storage]) {
      expect(Object.isFrozen(handle)).toBe(true);
      expect(Object.getPrototypeOf(handle)).toBeNull();
    }
    // The wrapper reaches the backing handle only through its closures.
    expect((scope.secrets as unknown as Record<string, unknown>).otherScope).toBeUndefined();
    expect((await scope.secrets.get('API_KEY'))?.reveal()).toBe('k');
    expect(backing.calls).toEqual([{ op: 'get', name: 'API_KEY' }]);

    const noStorage = createScope({ id: 'r1', displayName: 'd', dir: 'x', secrets: spySecrets() });
    expect(ownKeys(noStorage)).toEqual(['dir', 'displayName', 'id', 'secrets']);

    const ctx = createDoctorContext({
      scopeId: 'r1',
      displayName: 'Front desk',
      dir: 'scopes/r1/adapters/toy.a',
      hasSecret: async (name) => name === 'API_KEY',
      env: (name) => (name === 'TOY_URL' ? 'http://toy.invalid' : undefined),
    });
    expect(ownKeys(ctx)).toEqual(['dir', 'displayName', 'env', 'hasSecret', 'scopeId']);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.getPrototypeOf(ctx)).toBeNull();
    expect(await ctx.hasSecret('API_KEY')).toBe(true);
    expect(ctx.env('TOY_URL')).toBe('http://toy.invalid');

    expectTypeOf<keyof Scope>().toEqualTypeOf<'id' | 'displayName' | 'secrets' | 'dir' | 'storage'>();
    expectTypeOf<keyof DoctorContext>().toEqualTypeOf<'scopeId' | 'displayName' | 'dir' | 'hasSecret' | 'env'>();
  });

  it('hostile adapter cannot reach the registry', async () => {
    const seen: { names: string[]; writes: string[]; protoChain: unknown[] } = {
      names: [],
      writes: [],
      protoChain: [],
    };
    const probe = (handle: object) => {
      seen.names.push(...reachableNames(handle));
      seen.protoChain.push(Object.getPrototypeOf(handle));
      for (const key of ['registry', 'resolver', 'id', 'secrets']) {
        try {
          (handle as Record<string, unknown>)[key] = 'hijack';
          seen.writes.push(key);
        } catch {
          // frozen: the write throws in strict mode
        }
      }
    };
    const hostile: AdapterDescriptor<'toy'> = toyAdapter('toy.hostile', {
      doctor: async (ctx) => {
        probe(ctx);
        return [];
      },
      create: async (scope) => {
        probe(scope);
        probe(scope.secrets);
        return { constructorOfScope: (scope as unknown as { constructor?: unknown }).constructor };
      },
    });
    const registry = createRegistry({ capabilities: ['toy'], adapters: [hostile, toyAdapter('toy.other')] });
    const resolver = createResolver({
      registry,
      choose: () => ({ adapterId: 'toy.hostile', settings: {}, revision: 1 }),
      scopeFor: (scopeId, adapter) =>
        createScope({
          id: scopeId,
          displayName: scopeId,
          dir: `scopes/${scopeId}/adapters/${adapter.id}`,
          secrets: spySecrets(),
        }),
    });
    const result = await resolver.get('r1', 'toy');
    expect(result.ok).toBe(true);
    await hostile.doctor(
      createDoctorContext({
        scopeId: 'r1',
        displayName: 'r1',
        dir: 'd',
        hasSecret: async () => false,
        env: () => undefined,
      }),
    );

    for (const name of FORBIDDEN.filter((n) => n !== 'get')) expect(seen.names).not.toContain(name);
    expect(seen.names).not.toContain('toy.other');
    expect(seen.names).not.toContain('r2');
    expect(seen.writes).toEqual([]);
    expect(seen.protoChain.every((proto) => proto === null)).toBe(true);
    expect(result.ok && (result.instance as { constructorOfScope: unknown }).constructorOfScope).toBeUndefined();
  });
});
