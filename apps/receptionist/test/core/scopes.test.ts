import { mkdirSync, mkdtempSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createScopedSecrets,
  decodeSecretKey,
  encodeSecretKey,
  isAdapterId,
  type SecretKey,
  secretKey,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { scopeFor } from '../../src/core/scopes.js';
import type { HomePath } from '../../src/store/slug.js';

/** A fresh home with the given receptionist directories. */
function homeWith(...slugs: string[]): HomePath {
  const home = mkdtempSync(join(tmpdir(), 'cardea-scopes-'));
  mkdirSync(join(home, 'receptionists'), { mode: 0o700 });
  for (const slug of slugs) mkdirSync(join(home, 'receptionists', slug), { mode: 0o700 });
  return home as HomePath;
}

describe('scopeFor (B4.13)', () => {
  it('scope dir is the per-adapter directory', () => {
    const home = homeWith('studio');
    const dir = scopeFor(home, 'studio', 'secrets.local');
    const receptionist = join(home, 'receptionists', 'studio');
    expect(dir).toBe(join(receptionist, 'adapters', 'secrets.local'));
    expect(statSync(dir).isDirectory()).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(receptionist, 'adapters')).mode & 0o777).toBe(0o700);
    expect(realpathSync(dir)).toBe(join(realpathSync(receptionist), 'adapters', 'secrets.local'));
    // Never the receptionist root, and each adapter gets its own sibling.
    const sibling = scopeFor(home, 'studio', 'memory.sqlite');
    expect(dir).not.toBe(receptionist);
    expect(sibling).not.toBe(dir);
    // Calling it again returns the same directory.
    expect(scopeFor(home, 'studio', 'secrets.local')).toBe(dir);
  });

  it('every registered adapter id passes the grammar, gets a scope and can hold its secrets', async () => {
    const home = homeWith('studio');
    expect(ADAPTERS.map((a) => a.id)).toContain('voice_runtime.carrier_speech');
    const written = new Map<string, string>();
    const backend = {
      read: async (key: SecretKey) => written.get(encodeSecretKey(key)),
      write: async (key: SecretKey, value: string) => void written.set(encodeSecretKey(key), value),
      remove: async (key: SecretKey) => void written.delete(encodeSecretKey(key)),
    };
    for (const adapter of ADAPTERS) {
      expect(isAdapterId(adapter.id), adapter.id).toBe(true);
      const dir = scopeFor(home, 'studio', adapter.id);
      expect(dir).toBe(join(home, 'receptionists', 'studio', 'adapters', adapter.id));
      const secrets = createScopedSecrets({
        scopeId: 'studio',
        adapterId: adapter.id,
        specs: adapter.secrets,
        backend,
      });
      // A name every adapter could use, encoded and decoded back to the same key.
      const key = secretKey('studio', adapter.id, 'PROBE');
      expect(decodeSecretKey(encodeSecretKey(key)), adapter.id).toEqual(key);
      for (const spec of adapter.secrets) expect(await secrets.get(spec.name), adapter.id).toBeUndefined();
    }
    // Distinct adapters never share a scope directory or a secret name.
    const ids = ADAPTERS.map((a) => a.id);
    expect(new Set(ids.map((id) => scopeFor(home, 'studio', id))).size).toBe(ids.length);
    expect(new Set(ids.map((id) => encodeSecretKey(secretKey('studio', id, 'PROBE')))).size).toBe(ids.length);
  });

  it('refuses a bad slug, a bad adapter id or a missing receptionist', () => {
    const home = homeWith('studio');
    expect(() => scopeFor(home, '../studio', 'secrets.local')).toThrow();
    expect(() => scopeFor(home, 'studio', '..')).toThrow(/adapter id/);
    expect(() => scopeFor(home, 'studio', 'secrets.local/../x')).toThrow(/adapter id/);
    expect(() => scopeFor(home, 'studio', 'secrets')).toThrow(/adapter id/);
    expect(() => scopeFor(home, 'studio', '_voice.x')).toThrow(/adapter id/);
    expect(() => scopeFor(home, 'studio', 'voice_runtime.a/b')).toThrow(/adapter id/);
    expect(() => scopeFor(home, 'missing', 'secrets.local')).toThrow(/does not exist/);
  });

  it('symlinked scope dir is refused', () => {
    // The adapter directory is a symlink to a sibling adapter's directory.
    const home = homeWith('studio', 'other');
    const sibling = scopeFor(home, 'studio', 'memory.sqlite');
    symlinkSync(sibling, join(home, 'receptionists', 'studio', 'adapters', 'secrets.local'));
    expect(() => scopeFor(home, 'studio', 'secrets.local')).toThrow(/symlink/);

    // The adapters directory is a symlink to the receptionist root.
    const home2 = homeWith('studio');
    symlinkSync(join(home2, 'receptionists', 'studio'), join(home2, 'receptionists', 'studio', 'adapters'));
    expect(() => scopeFor(home2, 'studio', 'secrets.local')).toThrow(/symlink/);

    // The receptionist directory is a symlink to another receptionist.
    const home3 = homeWith('other');
    symlinkSync(join(home3, 'receptionists', 'other'), join(home3, 'receptionists', 'studio'));
    expect(() => scopeFor(home3, 'studio', 'secrets.local')).toThrow(/symlink/);

    // The adapters directory is a symlink out of the home.
    const home4 = homeWith('studio');
    symlinkSync('/', join(home4, 'receptionists', 'studio', 'adapters'));
    expect(() => scopeFor(home4, 'studio', 'secrets.local')).toThrow(/symlink/);
  });
});
