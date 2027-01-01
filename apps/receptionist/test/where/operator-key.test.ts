// The one reader of the operator's SSH public key (PANT-4968): it names the `.pub` file only, and hands on
// nothing that is not one Ed25519 public key line.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isPublicKeyLine,
  NO_PUBLIC_KEY,
  operatorPublicKey,
  operatorPublicKeyPath,
} from '../../src/where/operator-key.js';

const PUBLIC = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEexampleexampleexampleexampleexampleexample0 operator@example';
const src = fileURLToPath(new URL('../../src', import.meta.url));

describe('the operator public key', () => {
  it('is the .pub file of the Ed25519 pair, below the home it is given', () => {
    expect(operatorPublicKeyPath('/opt/example')).toBe('/opt/example/.ssh/id_ed25519.pub');
    expect(operatorPublicKeyPath().endsWith('.pub')).toBe(true);
  });

  it('returns one public key line, trimmed', async () => {
    expect(await operatorPublicKey(async () => `${PUBLIC}\n`)).toBe(PUBLIC);
    expect(await operatorPublicKey(async () => 'ssh-ed25519 AAAAC3Nza=')).toBe('ssh-ed25519 AAAAC3Nza=');
  });

  it('refuses anything that is not one Ed25519 public key line', async () => {
    // The opening and closing lines OpenSSH puts round a private key, with no key between them.
    const privateHalf = '-----BEGIN OPENSSH PRIVATE KEY-----\nnot a key\n-----END OPENSSH PRIVATE KEY-----';
    for (const text of ['', 'ssh-rsa AAAAB3Nza operator@example', `${PUBLIC}\n${PUBLIC}`, privateHalf, `x ${PUBLIC}`]) {
      expect(isPublicKeyLine(text.trim())).toBe(false);
      await expect(operatorPublicKey(async () => text)).rejects.toThrow(NO_PUBLIC_KEY);
    }
  });

  it('throws the error of the caller that asked, so each keeps its own type', async () => {
    class Own extends Error {}
    await expect(
      operatorPublicKey(
        async () => 'not a key',
        (message) => new Own(message),
      ),
    ).rejects.toBeInstanceOf(Own);
  });

  it('is the only source file that names a key in the SSH folder', () => {
    const named: string[] = [];
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      if (/id_(?:ed25519|rsa|ecdsa)/.test(readFileSync(join(src, file), 'utf8'))) named.push(file);
    }
    expect(named).toEqual(['where/operator-key.ts']);
  });
});
