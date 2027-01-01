// The release-keys folder holds public keys only (PANT-4968): every key file there parses as an Ed25519
// public key, and none of them is, or contains, a private key. An update is installed only when its signature
// matches one of these keys, so a private key committed here by mistake would let anybody sign a release.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const folder = fileURLToPath(new URL('../../release-keys', import.meta.url));
const files = readdirSync(folder).sort();
const keys = files.filter((name) => name.endsWith('.pem'));

describe('release-keys', () => {
  it('holds key files and its README, nothing else', () => {
    expect(keys.length).toBeGreaterThan(0);
    expect(files.filter((name) => !name.endsWith('.pem'))).toEqual(['README.md']);
  });

  it.each(keys)('%s is one Ed25519 public key', (name) => {
    const text = readFileSync(join(folder, name), 'utf8');
    expect(text.match(/-----BEGIN [A-Z ]+-----/g)).toEqual(['-----BEGIN PUBLIC KEY-----']);
    const key = createPublicKey(text);
    expect(key.type).toBe('public');
    expect(key.asymmetricKeyType).toBe('ed25519');
  });

  it.each(keys)('%s is not a private key', (name) => {
    const text = readFileSync(join(folder, name), 'utf8');
    expect(text).not.toMatch(/PRIVATE/);
    expect(() => createPrivateKey(text)).toThrow();
  });

  it('the README says so first', () => {
    const readme = readFileSync(join(folder, 'README.md'), 'utf8');
    expect(readme.split('\n').slice(0, 3).join('\n')).toContain('**This folder holds public keys only.**');
  });
});
