import { describe, expect, it } from 'vitest';
import { tunnelFindings } from '../../src/tunnel/doctor.js';
import { LINK_REMOVED } from '../../src/tunnel/port.js';

describe('tunnel doctor findings', () => {
  it('reports provider and public address offline', () => {
    const levels = (input: Parameters<typeof tunnelFindings>[0]) =>
      Object.fromEntries(tunnelFindings(input).map((finding) => [finding.id, finding.level]));

    expect(levels({ settings: {} })).toEqual({ 'tunnel.provider': 'warn', 'tunnel.public_base_url': 'warn' });
    expect(
      levels({ settings: { tunnel: { provider: 'tailscale' }, public_base_url: 'https://desk.example.test' } }),
    ).toEqual({ 'tunnel.provider': 'ok', 'tunnel.public_base_url': 'ok' });
    const own = tunnelFindings({
      settings: { tunnel: { provider: 'own_url' }, public_base_url: 'http://a.example.com' },
    });
    expect(own.find((finding) => finding.id === 'tunnel.public_base_url')).toMatchObject({
      level: 'fail',
      message: expect.stringContaining('https'),
    });
  });

  it('D264: an install still set to the changing link of older versions fails, naming the two fixed addresses', () => {
    const findings = tunnelFindings({
      settings: { tunnel: { provider: 'cloudflared' }, public_base_url: 'https://old-words.example.test' },
    });
    expect(findings).toEqual([{ id: 'tunnel.provider', level: 'fail', message: LINK_REMOVED }]);
    expect(LINK_REMOVED).toMatch(/Tailscale/);
    expect(LINK_REMOVED).toMatch(/https address of your own/);
    expect(LINK_REMOVED).toMatch(/no call can arrive/);
  });
});
