import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AdapterDescriptor, createRegistry, defaultSelector, ENGINE_CAPABILITY_IDS } from '../src/index.js';
import { toyAdapter } from '../src/testing/index.js';

const build =
  (...adapters: AdapterDescriptor<string>[]) =>
  () =>
    createRegistry({ capabilities: ['toy', 'secrets'], adapters });

describe('registry skeleton', () => {
  it('unknown descriptor version is rejected', () => {
    const wrong = { ...toyAdapter('toy.wrong'), descriptorVersion: 2 } as unknown as AdapterDescriptor<string>;
    expect(() => createRegistry({ capabilities: ['toy'], adapters: [wrong] })).toThrow(/toy\.wrong/);

    const { descriptorVersion: _dropped, ...rest } = toyAdapter('toy.missing');
    const missing = rest as unknown as AdapterDescriptor<string>;
    expect(() => createRegistry({ capabilities: ['toy'], adapters: [toyAdapter('toy.ok'), missing] })).toThrow(
      /toy\.missing/,
    );
  });

  it('two adapters side by side, one active', () => {
    const registry = createRegistry({ capabilities: ['toy'], adapters: [toyAdapter('toy.a'), toyAdapter('toy.b')] });
    expect(registry.byCapability('toy').map((descriptor) => descriptor.id)).toEqual(['toy.a', 'toy.b']);
    expect(registry.byCapability('other')).toEqual([]);
    expect(registry.get('toy.b')?.id).toBe('toy.b');
    expect(registry.get('toy.c')).toBeUndefined();

    const select = defaultSelector('toy.b');
    expect(select({ scopeId: 'r1', capability: 'toy', sessionId: 's1' })).toEqual({ adapterId: 'toy.b' });
    expect(select({ scopeId: 'r2', capability: 'toy', sessionId: 's2' })).toEqual({ adapterId: 'toy.b' });
  });
});

describe('registry rules (B4.1, B4.15, B4.16)', () => {
  it('wrong id prefix is rejected', () => {
    const wrong = { ...toyAdapter('toy.x'), id: 'other.x' } as unknown as AdapterDescriptor<string>;
    expect(build(wrong)).toThrow(/adapter other\.x: id must start with "toy\."/);
    const bare = { ...toyAdapter('toy.x'), id: 'toy.' } as unknown as AdapterDescriptor<string>;
    expect(build(bare)).toThrow(/adapter toy\.:/);
    const undeclared = {
      ...toyAdapter('toy.x'),
      id: 'llm.x',
      capability: 'llm',
    } as unknown as AdapterDescriptor<string>;
    expect(build(undeclared)).toThrow(/adapter llm\.x: capability llm is not declared/);
  });

  it('duplicate id is rejected', () => {
    expect(build(toyAdapter('toy.a'), toyAdapter('toy.b'), toyAdapter('toy.a'))).toThrow(
      /adapter toy\.a: duplicate id/,
    );
  });

  it('adapter with no wizard steps is rejected', () => {
    const withSettings = toyAdapter('toy.settings', {
      settingsSchema: z.object({ greeting: z.string() }).strict(),
      wizardSteps: [],
    });
    expect(build(withSettings)).toThrow(/adapter toy\.settings: no wizard steps/);
    const withSecret = toyAdapter('toy.secret', {
      secrets: [{ name: 'API_KEY', purpose: 'p', required: true }],
      wizardSteps: [],
    });
    expect(build(withSecret)).toThrow(/adapter toy\.secret: no wizard steps/);
    expect(build(toyAdapter('toy.bare', { wizardSteps: [] }))).toThrow(/adapter toy\.bare: no wizard steps/);
  });

  it('adapter with no doctor is rejected', () => {
    const noDoctor = { ...toyAdapter('toy.nodoc'), doctor: undefined } as unknown as AdapterDescriptor<string>;
    expect(build(noDoctor)).toThrow(/adapter toy\.nodoc: no doctor check/);
  });

  it('needsStorage on a non-first-party adapter is rejected', () => {
    expect(build(toyAdapter('toy.third', { firstParty: false, needsStorage: true }))).toThrow(
      /adapter toy\.third: needsStorage is allowed only on a first-party adapter/,
    );
    expect(build(toyAdapter('toy.first', { firstParty: true, needsStorage: true }))).not.toThrow();
    expect(build(toyAdapter('toy.thirdplain', { firstParty: false }))).not.toThrow();
  });

  it('secret spec using the reserved operator-token name is rejected', () => {
    for (const name of ['OPERATOR_TOKEN', 'operator_token']) {
      const adapter = toyAdapter('toy.token', { secrets: [{ name, purpose: 'p', required: false }] });
      expect(build(adapter)).toThrow(/adapter toy\.token: secret name .* is reserved for the operator token/);
    }
  });

  it('routes follow the grammar', () => {
    const withRoutes = (routes: unknown) =>
      ({ ...toyAdapter('toy.routes'), routes }) as unknown as AdapterDescriptor<string>;
    const hook = { kind: 'http', method: 'POST', pathSuffix: 'voice', rawBody: true };
    const thirteen = Array.from({ length: 13 }, (_, n) => ({ kind: 'http', method: 'GET', pathSuffix: `s${n}` }));

    // Well-formed templates are accepted and kept on the descriptor.
    const routes = [
      hook,
      { kind: 'http', method: 'GET', pathSuffix: 'status-2' },
      { kind: 'ws', method: 'GET', pathSuffix: 'relay' },
    ];
    expect(createRegistry({ capabilities: ['toy'], adapters: [withRoutes(routes)] }).get('toy.routes')?.routes).toEqual(
      routes,
    );
    expect(build(withRoutes([]))).not.toThrow();
    expect(build(withRoutes(thirteen.slice(0, 12)))).not.toThrow();

    // Malformed ones are rejected, naming the adapter.
    const bad: [string, unknown, RegExp][] = [
      ['a wildcard', [{ ...hook, pathSuffix: '*' }], /pathSuffix/],
      ['a slash', [{ ...hook, pathSuffix: '/hook' }], /pathSuffix/],
      ['a parameter', [{ ...hook, pathSuffix: ':id' }], /pathSuffix/],
      ['an uppercase suffix', [{ ...hook, pathSuffix: 'Voice' }], /pathSuffix/],
      ['an empty suffix', [{ ...hook, pathSuffix: '' }], /pathSuffix/],
      ['a 33-character suffix', [{ ...hook, pathSuffix: 'a'.repeat(33) }], /pathSuffix/],
      ['thirteen templates', thirteen, /13 templates; at most 12/],
      ['rawBody on a GET', [{ kind: 'http', method: 'GET', pathSuffix: 'voice', rawBody: true }], /rawBody/],
      ['rawBody on a ws template', [{ kind: 'ws', method: 'GET', pathSuffix: 'relay', rawBody: true }], /rawBody/],
      ['rawBody false', [{ ...hook, rawBody: false }], /rawBody/],
      ['a ws POST', [{ kind: 'ws', method: 'POST', pathSuffix: 'relay' }], /ws template/],
      ['an unknown kind', [{ ...hook, kind: 'sse' }], /kind/],
      ['an unknown method', [{ ...hook, method: 'PUT' }], /method/],
      ['an extra key', [{ ...hook, handler: 'x' }], /key/],
      ['a repeated template', [hook, hook], /repeats/],
      ['null', null, /must be a list/],
      ['a template that is not an object', ['voice'], /not a route template/],
    ];
    for (const [what, value, reason] of bad) {
      expect(build(withRoutes(value)), what).toThrow(/^adapter toy\.routes: /);
      expect(build(withRoutes(value)), what).toThrow(reason);
    }
  });

  it('non-first-party secrets adapter is rejected', () => {
    const third = { ...toyAdapter('toy.x'), id: 'secrets.vault', capability: 'secrets', firstParty: false };
    expect(build(third as unknown as AdapterDescriptor<string>)).toThrow(
      /adapter secrets\.vault: a secrets adapter must be first-party/,
    );
    const first = { ...third, firstParty: true };
    expect(build(first as unknown as AdapterDescriptor<string>)).not.toThrow();
  });

  it('settings schema must be strict', () => {
    const loose = toyAdapter('toy.loose', { settingsSchema: z.object({ a: z.string() }) });
    expect(build(loose)).toThrow(/adapter toy\.loose: settingsSchema must be a strict Zod object/);
  });

  it('the engine declares its five capability ids', () => {
    expect([...ENGINE_CAPABILITY_IDS]).toEqual(['secrets', 'memory', 'llm', 'stt', 'tts']);
    expect(Object.isFrozen(ENGINE_CAPABILITY_IDS)).toBe(true);
  });
});
