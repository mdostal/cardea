import { describe, expect, it } from 'vitest';
import {
  createScopedSecrets,
  encodeSecretKey,
  parseSecretKey,
  RESERVED_OPERATOR_TOKEN_NAME,
  Secret,
  type SecretBackend,
  type SecretDeclaration,
  type SecretKey,
} from '../src/index.js';

/** An in-memory backend keyed by the encoded name, recording every call. */
function memoryBackend(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  const calls: string[] = [];
  const backend: SecretBackend = {
    async read(key: SecretKey) {
      calls.push(`read ${encodeSecretKey(key)}`);
      return values.get(encodeSecretKey(key));
    },
    async write(key: SecretKey, value: string) {
      calls.push(`write ${encodeSecretKey(key)}`);
      values.set(encodeSecretKey(key), value);
    },
    async remove(key: SecretKey) {
      calls.push(`remove ${encodeSecretKey(key)}`);
      values.delete(encodeSecretKey(key));
    },
  };
  return { backend, values, calls };
}

const name = (raw: string) => encodeSecretKey(parseSecretKey(raw));

const alphaSpecs: SecretDeclaration[] = [{ name: 'API_KEY', purpose: 'test key', required: true }];
const betaSpecs: SecretDeclaration[] = [
  { name: 'TOKEN', purpose: 'test token', required: true },
  { name: 'SIGNING_SECRET', purpose: 'webhook signing', required: false, receptionistOnly: true },
];

describe('scoped secrets (B4.2, B4.3, B4.16)', () => {
  it('adapter reads only its declared names', async () => {
    const { backend } = memoryBackend({
      [name('studio/llm.alpha/API_KEY')]: 'alpha-value',
      [name('studio/llm.beta/TOKEN')]: 'beta-value',
    });
    const alpha = createScopedSecrets({ scopeId: 'studio', adapterId: 'llm.alpha', specs: alphaSpecs, backend });
    const beta = createScopedSecrets({ scopeId: 'studio', adapterId: 'llm.beta', specs: betaSpecs, backend });

    expect((await alpha.get('API_KEY'))?.reveal()).toBe('alpha-value');
    expect((await beta.get('TOKEN'))?.reveal()).toBe('beta-value');
    // One adapter asking for the other's name is refused, in either direction.
    await expect(alpha.get('TOKEN')).rejects.toThrow(/llm\.alpha.*not declared/);
    await expect(beta.get('API_KEY')).rejects.toThrow(/llm\.beta.*not declared/);
    // A name in nobody's specs, and a key-shaped string, are refused too.
    await expect(alpha.get('OTHER')).rejects.toThrow(/not declared/);
    await expect(alpha.get('studio/llm.beta/TOKEN')).rejects.toThrow(/not declared/);
    // Another receptionist's value is never read: the scope is fixed at creation.
    const other = createScopedSecrets({ scopeId: 'other', adapterId: 'llm.alpha', specs: alphaSpecs, backend });
    expect(await other.get('API_KEY')).toBeUndefined();
    // The handle exposes nothing to enumerate and cannot be changed.
    expect(Object.keys(alpha).sort()).toEqual(['delete', 'get', 'set']);
    expect(Object.getPrototypeOf(alpha)).toBeNull();
    expect(Object.isFrozen(alpha)).toBe(true);
  });

  it('operator token name is reserved', async () => {
    const { backend, calls } = memoryBackend();
    expect(() =>
      createScopedSecrets({
        scopeId: 'studio',
        adapterId: 'llm.alpha',
        specs: [{ name: RESERVED_OPERATOR_TOKEN_NAME, purpose: 'x', required: true }],
        backend,
      }),
    ).toThrow(/reserved for the operator token/);
    const alpha = createScopedSecrets({ scopeId: 'studio', adapterId: 'llm.alpha', specs: alphaSpecs, backend });
    await expect(alpha.get(RESERVED_OPERATOR_TOKEN_NAME)).rejects.toThrow(/reserved/);
    await expect(alpha.set(RESERVED_OPERATOR_TOKEN_NAME, Secret.of('x'))).rejects.toThrow(/reserved/);
    await expect(alpha.delete(RESERVED_OPERATOR_TOKEN_NAME)).rejects.toThrow(/reserved/);
    expect(calls).toEqual([]);
  });

  it('install default only when allowed', async () => {
    const { backend } = memoryBackend({
      [name('_install/llm.beta/TOKEN')]: 'shared-token',
      [name('_install/llm.beta/SIGNING_SECRET')]: 'shared-signing',
    });
    const used: string[] = [];
    const beta = createScopedSecrets({
      scopeId: 'studio',
      adapterId: 'llm.beta',
      specs: betaSpecs,
      backend,
      onInstallDefaultUse: (n) => used.push(n),
    });
    // No own key: the install default is read and reported.
    expect((await beta.get('TOKEN'))?.reveal()).toBe('shared-token');
    expect(used).toEqual(['TOKEN']);
    // receptionistOnly: the install default is never read.
    expect(await beta.get('SIGNING_SECRET')).toBeUndefined();
    expect(used).toEqual(['TOKEN']);
    // An own key wins and is not reported.
    await beta.set('TOKEN', Secret.of('own-token'));
    expect((await beta.get('TOKEN'))?.reveal()).toBe('own-token');
    expect(used).toEqual(['TOKEN']);
    // The install scope itself reads its own keys and reports nothing.
    const install = createScopedSecrets({
      scopeId: '_install',
      adapterId: 'llm.beta',
      specs: betaSpecs,
      backend,
      onInstallDefaultUse: (n) => used.push(n),
    });
    expect((await install.get('TOKEN'))?.reveal()).toBe('shared-token');
    expect(used).toEqual(['TOKEN']);
  });

  it('set and delete act only on declared names', async () => {
    const { backend, values, calls } = memoryBackend({ [name('studio/llm.beta/TOKEN')]: 'beta-value' });
    const alpha = createScopedSecrets({ scopeId: 'studio', adapterId: 'llm.alpha', specs: alphaSpecs, backend });
    const before = new Map(values);
    await expect(alpha.set('TOKEN', Secret.of('stolen'))).rejects.toThrow(/not declared/);
    await expect(alpha.delete('TOKEN')).rejects.toThrow(/not declared/);
    await expect(alpha.set('UNDECLARED', Secret.of('x'))).rejects.toThrow(/not declared/);
    await expect(alpha.delete('UNDECLARED')).rejects.toThrow(/not declared/);
    // A forbidden character in a value, or a plain string, is refused before writing.
    await expect(alpha.set('API_KEY', Secret.of('a\nb'))).rejects.toThrow(/newline/);
    await expect(alpha.set('API_KEY', 'plain' as unknown as Secret)).rejects.toThrow(/as a Secret/);
    expect(values).toEqual(before);
    expect(calls).toEqual([]);
    // A declared name works.
    await alpha.set('API_KEY', Secret.of('alpha-value'));
    expect(values.get(name('studio/llm.alpha/API_KEY'))).toBe('alpha-value');
    await alpha.delete('API_KEY');
    expect(values.has(name('studio/llm.alpha/API_KEY'))).toBe(false);
  });

  it('refusals never carry a secret value', async () => {
    const { backend } = memoryBackend();
    const alpha = createScopedSecrets({ scopeId: 'studio', adapterId: 'llm.alpha', specs: alphaSpecs, backend });
    const error = await alpha.set('API_KEY', Secret.of('sk-placeholder=\n')).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain('sk-placeholder');
  });

  it('rejects a bad scope, adapter id or declared name at creation', () => {
    const { backend } = memoryBackend();
    expect(() => createScopedSecrets({ scopeId: 'Studio', adapterId: 'llm.alpha', specs: [], backend })).toThrow();
    expect(() => createScopedSecrets({ scopeId: 'studio', adapterId: 'llm', specs: [], backend })).toThrow();
    expect(() =>
      createScopedSecrets({
        scopeId: 'studio',
        adapterId: 'llm.alpha',
        specs: [{ name: 'bad__name', purpose: 'x', required: true }],
        backend,
      }),
    ).toThrow();
  });
});
