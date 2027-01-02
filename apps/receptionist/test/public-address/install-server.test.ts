// The one-command server install (PANT-2886): what it trusts and what it puts on the internet. The install itself is
// proven by scripts/server-rehearsal.mjs in the cardea-ops repository, which is opt-in.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const script = read('scripts/install-server');

describe('scripts/install-server', () => {
  it('trusts the release key this repository trusts', () => {
    expect(script).toContain(read('release-keys/cardea-1.pem').trim());
  });

  it('passes only the phone company’s routes on, to the public listener alone', () => {
    const caddyfile = script.slice(
      script.indexOf('put "$ETC/Caddyfile"'),
      script.indexOf('put "/etc/systemd/system/$WEB'),
    );
    expect(caddyfile.match(/@calls path .*/g)).toEqual(['@calls path /hooks/* /ws/* /_cardea/ping']);
    expect(caddyfile.match(/reverse_proxy .*/g)).toEqual(['reverse_proxy 127.0.0.1:$PUBLIC_PORT {']);
    // The operator listener is named once, for the question about a certificate.
    expect(caddyfile.match(/.*\$OPERATOR_PORT.*/g)?.map((line) => line.trim())).toEqual([
      'ask http://127.0.0.1:$OPERATOR_PORT/_cardea/certificate',
    ]);
  });

  it('checks everything it downloads, and has a checksum for both processors', () => {
    for (const sum of ['NODE_SHA256_x64', 'NODE_SHA256_arm64'])
      expect(script).toMatch(new RegExp(`^${sum}=[0-9a-f]{64}$`, 'm'));
    for (const sum of ['CADDY_SHA512_amd64', 'CADDY_SHA512_arm64']) {
      expect(script).toMatch(new RegExp(`^${sum}=[0-9a-f]{128}$`, 'm'));
    }
    expect(script).toContain('checked "$work/$name" sha256');
    expect(script).toContain('checked "$work/$name" sha512');
    expect(script).toContain('verified "$archive" "$version"');
  });
});
