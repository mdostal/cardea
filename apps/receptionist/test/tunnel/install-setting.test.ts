import { describe, expect, it } from 'vitest';
import { parseTunnelSetting } from '../../src/tunnel/setting.js';
import { runPublicAddressStep } from '../../src/wizard/steps/public-address.js';
import { fakeInstallSettings, fakeProvider } from '../support/fake-tunnel-seams.js';

const LOCAL = { host: '127.0.0.1', port: 18080 };

describe('S1.91 install setting', () => {
  it('provider is validated and audited', async () => {
    expect(parseTunnelSetting({ provider: 'tailscale' })).toEqual({ provider: 'tailscale' });
    expect(parseTunnelSetting({ provider: 'own_url' })).toEqual({ provider: 'own_url' });
    // `cloudflared` is what versions before 0.1.3 stored for the changing link; it cannot be chosen any more (D264).
    for (const bad of [
      { provider: 'ngrok-secret-value' },
      {},
      { provider: 'tailscale', extra: 1 },
      'tailscale',
      { provider: 'cloudflared' },
    ]) {
      let message = '';
      try {
        parseTunnelSetting(bad);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^Invalid tunnel setting/);
      if (typeof bad === 'object' && 'provider' in bad && !('extra' in bad)) {
        expect(message).toContain('tunnel.provider must be one of: tailscale, own_url');
        expect(message).not.toContain('ngrok-secret-value');
      }
    }

    // The wizard step changes the install document through the settings seam: one audit row per key, no values.
    const install = fakeInstallSettings();
    const { provider } = fakeProvider('own_url', ['https://a.example.com/cardea']);
    await runPublicAddressStep(
      { provider: 'own_url', url: 'https://a.example.com/cardea/' },
      {
        local: LOCAL,
        provider: async () => provider,
        install: install.port,
        say: () => {},
        check: async () => ({ outcome: 'reachable' }),
      },
    );
    expect(install.doc).toEqual({ tunnel: { provider: 'own_url' }, public_base_url: 'https://a.example.com/cardea' });
    expect(install.audit).toEqual([
      { action: 'install_setting_changed', key: 'tunnel.provider' },
      { action: 'install_setting_changed', key: 'public_base_url' },
    ]);
    expect(JSON.stringify(install.audit)).not.toContain('example.com');
  });

  it.todo(
    'provider is validated and audited against the real install settings service (needs f5-settings-model on dev)',
  );
});
