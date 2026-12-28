import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tunnelFindings } from '../../src/tunnel/doctor.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-doctor-'));
  homes.push(dir);
  return dir;
}

describe('tunnel doctor findings', () => {
  it('reports provider, binary and public address offline', () => {
    const levels = (input: Parameters<typeof tunnelFindings>[0]) =>
      Object.fromEntries(tunnelFindings(input).map((finding) => [finding.id, finding.level]));

    expect(levels({ home: home(), platform: 'linux', arch: 'x64', settings: {} })).toEqual({
      'tunnel.provider': 'warn',
      'tunnel.public_base_url': 'warn',
    });
    expect(
      levels({
        home: home(),
        platform: 'linux',
        arch: 'x64',
        settings: {
          tunnel: { provider: 'cloudflared' },
          public_base_url: 'https://amber-river-quiet-fox.trycloudflare.com',
        },
      }),
    ).toEqual({ 'tunnel.provider': 'ok', 'tunnel.binary': 'warn', 'tunnel.public_base_url': 'ok' });
    expect(
      levels({ home: home(), platform: 'win32', arch: 'arm64', settings: { tunnel: { provider: 'cloudflared' } } }),
    ).toMatchObject({ 'tunnel.binary': 'fail' });
    const own = tunnelFindings({
      home: home(),
      platform: 'linux',
      arch: 'x64',
      settings: { tunnel: { provider: 'own_url' }, public_base_url: 'http://a.example.com' },
    });
    expect(own.map((finding) => finding.id)).not.toContain('tunnel.binary');
    expect(own.find((finding) => finding.id === 'tunnel.public_base_url')).toMatchObject({
      level: 'fail',
      message: expect.stringContaining('https'),
    });
  });
});
