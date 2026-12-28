import { describe, expect, it } from 'vitest';
import {
  type AdapterDescriptor,
  createRegistry,
  createResolver,
  type ResolverChoice,
  type ResolverOptions,
} from '../src/index.js';
import {
  type DrainingInstance,
  drainingAdapter,
  failingAdapter,
  type SecretBearingInstance,
  secretBearingAdapter,
  spySecrets,
  testScope,
  toyAdapter,
} from '../src/testing/index.js';

/** Counts `create` calls on a descriptor without changing what it does. */
function counted(descriptor: AdapterDescriptor<'toy'>): AdapterDescriptor<'toy'> & { creates: string[] } {
  const creates: string[] = [];
  return Object.assign(
    {
      ...descriptor,
      create: async (scope: Parameters<AdapterDescriptor<'toy'>['create']>[0], settings: unknown) => {
        creates.push(scope.id);
        return descriptor.create(scope, settings);
      },
    },
    { creates },
  );
}

function setup(
  adapters: AdapterDescriptor<string>[],
  choice: (scopeId: string) => ResolverChoice | null,
  extra: Partial<ResolverOptions> = {},
) {
  const scopesBuilt: string[] = [];
  const resolver = createResolver({
    registry: createRegistry({ capabilities: ['toy'], adapters }),
    choose: (scopeId) => choice(scopeId),
    scopeFor: (scopeId, adapter) => {
      scopesBuilt.push(`${scopeId}/${adapter.id}`);
      return testScope(scopeId, adapter.id);
    },
    ...extra,
  });
  return { resolver, scopesBuilt };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('resolver (B4.5)', () => {
  it('creates once and reuses', async () => {
    const toy = counted(toyAdapter('toy.a'));
    const { resolver } = setup([toy], () => ({ adapterId: 'toy.a', settings: {}, revision: 1 }));
    const [first, second] = await Promise.all([resolver.get('r1', 'toy'), resolver.get('r1', 'toy')]);
    const third = await resolver.get('r1', 'toy');
    expect(first.ok && second.ok && third.ok).toBe(true);
    if (!first.ok || !second.ok || !third.ok) return;
    expect(second.instance).toBe(first.instance);
    expect(third.instance).toBe(first.instance);
    expect(toy.creates).toEqual(['r1']);
  });

  it('release disposes the instances of one scope and leaves the others', async () => {
    const toy = counted(drainingAdapter('toy.a'));
    const { resolver } = setup([toy], () => ({ adapterId: 'toy.a', settings: {}, revision: 1 }));
    const gone = await resolver.get('r1', 'toy');
    const kept = await resolver.get('r2', 'toy');
    if (!gone.ok || !kept.ok) throw new Error('expected both to resolve');
    await resolver.release('r1');
    expect((gone.instance as DrainingInstance).disposed).toBe(true);
    expect((kept.instance as DrainingInstance).disposeCalled).toBe(false);
    const again = await resolver.get('r2', 'toy');
    expect(again.ok && again.instance).toBe(kept.instance);
    // The scope is not closed for good: the host decides whether it is still served.
    const rebuilt = await resolver.get('r1', 'toy');
    expect(rebuilt.ok && rebuilt.instance !== gone.instance).toBe(true);
    expect(toy.creates).toEqual(['r1', 'r2', 'r1']);
    await resolver.release('nobody');
  });

  it('a revision change rebuilds and disposes the old instance', async () => {
    const toy = counted(drainingAdapter('toy.a'));
    let revision = 1;
    const { resolver } = setup([toy], () => ({ adapterId: 'toy.a', settings: { label: `rev${revision}` }, revision }));
    const old = await resolver.get('r1', 'toy');
    revision = 2;
    const fresh = await resolver.get('r1', 'toy');
    if (!old.ok || !fresh.ok) throw new Error('expected both to resolve');
    expect(fresh.instance).not.toBe(old.instance);
    expect((fresh.instance as DrainingInstance).settings).toEqual({ label: 'rev2' });
    await tick();
    expect((old.instance as DrainingInstance).disposeCalled).toBe(true);
    expect((old.instance as DrainingInstance).disposed).toBe(true);
    expect((fresh.instance as DrainingInstance).disposeCalled).toBe(false);
    expect(toy.creates).toEqual(['r1', 'r1']);
  });

  it('a creation failure returns unavailable with a reason', async () => {
    const { resolver } = setup(
      [failingAdapter('toy.failing', 'toy service refused'), toyAdapter('toy.a')],
      (scopeId) =>
        scopeId === 'none'
          ? null
          : { adapterId: scopeId === 'r1' ? 'toy.failing' : 'toy.unknown', settings: {}, revision: 1 },
    );
    expect(await resolver.get('r1', 'toy')).toEqual({
      ok: false,
      reason: 'toy unavailable in r1: toy.failing failed to start: toy service refused',
    });
    expect(await resolver.get('r2', 'toy')).toEqual({
      ok: false,
      reason: 'toy unavailable in r2: adapter toy.unknown is not registered',
    });
    expect(await resolver.get('none', 'toy')).toEqual({
      ok: false,
      reason: 'toy unavailable in none: no adapter configured',
    });

    // Bad settings, a throwing choose and a throwing scopeFor are values too, never throws.
    const secret = secretBearingAdapter('toy.secret');
    const bad = setup([secret], () => ({
      adapterId: 'toy.secret',
      settings: { greeting: 1, extra: true },
      revision: 1,
    }));
    const badResult = await bad.resolver.get('r1', 'toy');
    expect(badResult.ok).toBe(false);
    expect(!badResult.ok && badResult.reason).toMatch(/toy\.secret settings are invalid \(.*greeting.*\)/);
    const broken = createResolver({
      registry: createRegistry({ capabilities: ['toy'], adapters: [toyAdapter('toy.a')] }),
      choose: () => {
        throw new Error('settings file unreadable');
      },
      scopeFor: () => {
        throw new Error('never');
      },
    });
    await expect(broken.get('r1', 'toy')).resolves.toEqual({
      ok: false,
      reason: 'toy unavailable in r1: configuration unreadable: settings file unreadable',
    });

    // A failure is not cached: the next get tries again.
    let fail = true;
    const flaky = counted(
      toyAdapter('toy.flaky', {
        create: async () => {
          if (fail) throw new Error('not yet');
          return { up: true };
        },
      }),
    );
    const retry = setup([flaky], () => ({ adapterId: 'toy.flaky', settings: {}, revision: 1 }));
    expect((await retry.resolver.get('r1', 'toy')).ok).toBe(false);
    fail = false;
    expect(await retry.resolver.get('r1', 'toy')).toEqual({ ok: true, adapterId: 'toy.flaky', instance: { up: true } });
    expect(flaky.creates).toEqual(['r1', 'r1']);
  });

  it('two scopes get separate instances', async () => {
    const secret = counted(secretBearingAdapter('toy.secret'));
    const { resolver, scopesBuilt } = setup([secret], (scopeId) => ({
      adapterId: 'toy.secret',
      settings: { greeting: `hello ${scopeId}` },
      revision: 1,
    }));
    const r1 = await resolver.get('r1', 'toy');
    const r2 = await resolver.get('r2', 'toy');
    if (!r1.ok || !r2.ok) throw new Error('expected both to resolve');
    expect(r1.instance).not.toBe(r2.instance);
    expect((r1.instance as SecretBearingInstance).scopeId).toBe('r1');
    expect((r2.instance as SecretBearingInstance).scopeId).toBe('r2');
    expect((r2.instance as SecretBearingInstance).greeting).toBe('hello r2');
    expect(scopesBuilt).toEqual(['r1/toy.secret', 'r2/toy.secret']);
    expect(secret.creates).toEqual(['r1', 'r2']);
  });
});

describe('drain rule (B4.17)', () => {
  it('a disposed-while-busy instance keeps serving open sessions after a revision change', async () => {
    let revision = 1;
    const { resolver } = setup([drainingAdapter('toy.draining')], () => ({
      adapterId: 'toy.draining',
      settings: {},
      revision,
    }));
    const oldResult = await resolver.get('r1', 'toy');
    if (!oldResult.ok) throw new Error(oldResult.reason);
    const old = oldResult.instance as DrainingInstance;
    const sessionA = old.openSession();
    const sessionB = old.openSession();

    revision = 2;
    const newResult = await resolver.get('r1', 'toy');
    if (!newResult.ok) throw new Error(newResult.reason);
    const fresh = newResult.instance as DrainingInstance;
    expect(fresh).not.toBe(old);
    await tick();

    // dispose() was called and stays pending while sessions are open.
    expect(old.disposeCalled).toBe(true);
    expect(old.disposed).toBe(false);
    expect(() => old.openSession()).toThrow(/draining/);

    // The open sessions keep receiving and sending.
    sessionA.send('still here');
    expect(sessionA.receive()).toEqual(['echo:still here']);
    sessionB.send('me too');
    expect(sessionB.receive()).toEqual(['echo:me too']);

    // New gets return the new instance, which takes new work.
    const again = await resolver.get('r1', 'toy');
    expect(again.ok && again.instance).toBe(fresh);
    fresh.openSession().close();

    sessionA.close();
    await tick();
    expect(old.disposed).toBe(false);
    sessionB.close();
    await tick();
    expect(old.disposed).toBe(true);
    expect(fresh.disposeCalled).toBe(false);

    // Shutting the resolver down drains the rest and stops handing out instances.
    await resolver.dispose();
    expect(fresh.disposed).toBe(true);
    expect(await resolver.get('r1', 'toy')).toEqual({
      ok: false,
      reason: 'toy unavailable in r1: the resolver is closed',
    });
  });

  it('an instance still being created when its revision is replaced is disposed once it exists', async () => {
    let release: (() => void) | undefined;
    const slow = drainingAdapter('toy.slow');
    const gated: AdapterDescriptor<'toy'> = {
      ...slow,
      create: async (scope, settings) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return slow.create(scope, settings);
      },
    };
    let revision = 1;
    const { resolver } = setup([gated, drainingAdapter('toy.fast')], () =>
      revision === 1
        ? { adapterId: 'toy.slow', settings: {}, revision }
        : { adapterId: 'toy.fast', settings: {}, revision },
    );
    const pendingOld = resolver.get('r1', 'toy');
    await tick();
    revision = 2;
    const fresh = await resolver.get('r1', 'toy');
    release?.();
    const old = await pendingOld;
    await tick();
    if (!old.ok || !fresh.ok) throw new Error('expected both to resolve');
    expect((old.instance as DrainingInstance).disposed).toBe(true);
    expect((fresh.instance as DrainingInstance).disposeCalled).toBe(false);
  });

  it('a dispose that fails is reported and does not break get', async () => {
    const errors: string[] = [];
    let revision = 1;
    const brittle = toyAdapter('toy.brittle', {
      create: async () => ({
        dispose: async () => {
          throw new Error('dispose blew up');
        },
      }),
    });
    const { resolver } = setup([brittle], () => ({ adapterId: 'toy.brittle', settings: {}, revision }), {
      onDisposeError: (adapterId, error) => errors.push(`${adapterId}: ${(error as Error).message}`),
    });
    await resolver.get('r1', 'toy');
    revision = 2;
    expect((await resolver.get('r1', 'toy')).ok).toBe(true);
    await tick();
    expect(errors).toEqual(['toy.brittle: dispose blew up']);
  });
});

describe('selection (B4.34)', () => {
  it('a non-active adapter is neither instantiated nor given its secrets', async () => {
    const active = counted(toyAdapter('toy.active'));
    const idle = counted(secretBearingAdapter('toy.idle'));
    const spies = new Map<string, ReturnType<typeof spySecrets>>();
    const resolver = createResolver({
      registry: createRegistry({ capabilities: ['toy'], adapters: [active, idle] }),
      choose: () => ({
        adapterId: 'toy.active',
        settings: {},
        revision: 1,
        sideBySide: { 'toy.idle': { greeting: 'hi' } },
      }),
      scopeFor: (scopeId, adapter) => {
        const spy = spySecrets({ API_KEY: 'k' });
        spies.set(adapter.id, spy);
        return testScope(scopeId, adapter.id, spy);
      },
      selector: () => undefined,
    });
    for (const sessionId of ['s1', 's2']) {
      const result = await resolver.get('r1', 'toy', { sessionId });
      expect(result.ok && result.adapterId).toBe('toy.active');
    }
    expect(await resolver.get('r1', 'toy')).toMatchObject({ ok: true, adapterId: 'toy.active' });
    expect(active.creates).toEqual(['r1']);
    expect(idle.creates).toEqual([]);
    expect(spies.has('toy.idle')).toBe(false);
    expect(spies.get('toy.active')?.calls).toEqual([]);

    // When a session does select it, only then is it created and does it read its secret.
    const picking = createResolver({
      registry: createRegistry({ capabilities: ['toy'], adapters: [active, idle] }),
      choose: () => ({
        adapterId: 'toy.active',
        settings: {},
        revision: 1,
        sideBySide: { 'toy.idle': { greeting: 'hi' } },
      }),
      scopeFor: (scopeId, adapter) => {
        const spy = spySecrets({ API_KEY: 'k' });
        spies.set(adapter.id, spy);
        return testScope(scopeId, adapter.id, spy);
      },
      selector: () => ({ adapterId: 'toy.idle' }),
    });
    const picked = await picking.get('r1', 'toy', { sessionId: 's3' });
    expect(picked.ok && (picked.instance as SecretBearingInstance)).toMatchObject({ greeting: 'hi', hasKey: true });
    expect(spies.get('toy.idle')?.calls).toEqual([{ op: 'get', name: 'API_KEY' }]);
  });

  it('each selection is reported once', async () => {
    const reports: string[] = [];
    const { resolver } = setup(
      [toyAdapter('toy.a'), toyAdapter('toy.b')],
      () => ({ adapterId: 'toy.a', settings: {}, revision: 1, sideBySide: { 'toy.b': {} } }),
      {
        selector: (ctx) =>
          ctx.sessionId === 'boom'
            ? (() => {
                throw new Error('selector bug');
              })()
            : { adapterId: 'toy.b' },
        onSelect: (scopeId, capability, sessionId, adapterId) =>
          reports.push(`${scopeId}/${capability}/${sessionId}=${adapterId}`),
      },
    );
    await resolver.get('r1', 'toy', { sessionId: 's1' });
    await resolver.get('r1', 'toy', { sessionId: 's2' });
    await resolver.get('r2', 'toy', { sessionId: 's3' });
    await resolver.get('r1', 'toy', { sessionId: 'boom' });
    await resolver.get('r1', 'toy');
    expect(reports).toEqual(['r1/toy/s1=toy.b', 'r1/toy/s2=toy.b', 'r2/toy/s3=toy.b', 'r1/toy/boom=toy.a']);
  });
});
