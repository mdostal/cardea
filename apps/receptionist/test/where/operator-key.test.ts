// The operator's SSH public key is handed over by the operator (D265): Cardea looks for none, and hands on
// nothing that is not one Ed25519 public key line.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepareServer } from '../../src/where/bootstrap.js';
import { GIVE_PUBLIC_KEY, isPublicKeyLine, NO_PUBLIC_KEY, operatorPublicKey } from '../../src/where/operator-key.js';

const PUBLIC = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEexampleexampleexampleexampleexampleexample0 operator@example';
const src = fileURLToPath(new URL('../../src', import.meta.url));

describe('the operator public key', () => {
  it('returns the line that was given, trimmed', () => {
    expect(operatorPublicKey(`${PUBLIC}\n`)).toBe(PUBLIC);
    expect(operatorPublicKey('ssh-ed25519 AAAAC3Nza=')).toBe('ssh-ed25519 AAAAC3Nza=');
  });

  it('refuses anything that is not one Ed25519 public key line', () => {
    // A block with opening and closing lines round it, which is how a private key file looks; not one key line.
    const block = '-----BEGIN SOMETHING ELSE-----\nnot a key\n-----END SOMETHING ELSE-----';
    for (const text of ['ssh-rsa AAAAB3Nza operator@example', `${PUBLIC}\n${PUBLIC}`, block, `x ${PUBLIC}`]) {
      expect(isPublicKeyLine(text.trim())).toBe(false);
      expect(() => operatorPublicKey(text)).toThrow(NO_PUBLIC_KEY);
    }
  });

  it('says how to give one when none was given, and never goes looking', () => {
    const told: (string | undefined)[] = [];
    for (const none of [undefined, '', '  \n'])
      expect(() =>
        operatorPublicKey(none, (message, tell) => {
          told.push(tell);
          return new Error(message);
        }),
      ).toThrow(NO_PUBLIC_KEY);
    expect(told).toEqual([GIVE_PUBLIC_KEY, GIVE_PUBLIC_KEY, GIVE_PUBLIC_KEY]);
    expect(GIVE_PUBLIC_KEY).toContain('--public-key-file <file>');
  });

  it('throws the error of the caller that asked, so each keeps its own type', () => {
    class Own extends Error {}
    expect(() => operatorPublicKey('not a key', (message) => new Own(message))).toThrow(Own);
  });

  it('reads no file: the module imports nothing, and no source file names a key file or the SSH folder', () => {
    expect(readFileSync(join(src, 'where/operator-key.ts'), 'utf8')).not.toMatch(/^import /m);
    const named: string[] = [];
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      if (/id_(?:ed25519|rsa|ecdsa)|['"`/]\.ssh\b/.test(readFileSync(join(src, file), 'utf8'))) named.push(file);
    }
    expect(named).toEqual([]);
  });

  it('lets OpenSSH choose the key for a server the operator already has', () => {
    const ran: string[][] = [];
    prepareServer('debian@server.example.org', (program, args) => {
      ran.push([program, ...args]);
      return true;
    });
    expect(ran).toEqual([
      ['ssh-copy-id', '-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=15', 'debian@server.example.org'],
    ]);
  });
});
