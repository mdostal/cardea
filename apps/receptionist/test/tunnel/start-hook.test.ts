import { describe, expect, it } from 'vitest';
import { createRebindRegistry, tunnelStartHook } from '../../src/tunnel/start-hook.js';
import { fakeInstallSettings, fakeProvider } from '../support/fake-tunnel-seams.js';

const LOCAL = { host: '127.0.0.1', port: 18080 };
const FIRST = 'https://amber-river-quiet-fox.trycloudflare.com';
const SECOND = 'https://cobalt-meadow-swift-owl.trycloudflare.com';

describe('tunnel start hook', () => {
  it('stores each new quick-tunnel address and re-binds, and stops the tunnel', async () => {
    const install = fakeInstallSettings({
      tunnel: { provider: 'cloudflared' },
      public_base_url: 'https://old-words.trycloudflare.com',
    });
    const cloudflared = fakeProvider('cloudflared', [FIRST]);
    const rebind = createRebindRegistry();
    const bound: string[] = [];
    const failures: string[] = [];
    rebind.register(() => {
      throw new Error('carrier said no');
    });
    rebind.register((url) => void bound.push(url));
    const hook = tunnelStartHook({
      install: install.port,
      local: () => LOCAL,
      cloudflared: async () => cloudflared.provider,
      rebind,
      onRebindFailure: (errors) => failures.push(...errors.map((error) => error.message)),
    });

    expect(hook.name).toBe('tunnel');
    await hook.start();
    expect(install.doc.public_base_url).toBe(FIRST);
    expect(bound).toEqual([FIRST]);
    expect(failures).toEqual(['carrier said no']);

    cloudflared.handles[0]?.emit(SECOND);
    await new Promise((resolve) => setImmediate(resolve));
    expect(install.doc.public_base_url).toBe(SECOND);
    expect(bound).toEqual([FIRST, SECOND]);

    await hook.stop();
    await hook.stop();
    expect(cloudflared.handles[0]?.stopped).toBe(1);
    cloudflared.handles[0]?.emit('https://late-words-after-stop.trycloudflare.com');
    expect(install.doc.public_base_url).toBe(SECOND);
  });

  it('own_url starts nothing and keeps the stored address', async () => {
    const install = fakeInstallSettings({ tunnel: { provider: 'own_url' }, public_base_url: 'https://a.example.com' });
    let built = 0;
    const hook = tunnelStartHook({
      install: install.port,
      local: () => LOCAL,
      cloudflared: async () => {
        built += 1;
        return fakeProvider('cloudflared', [FIRST]).provider;
      },
      rebind: createRebindRegistry(),
    });
    await hook.start();
    await hook.stop();
    expect(built).toBe(0);
    expect(install.audit).toEqual([]);
  });

  it('an unchanged address is not written again', async () => {
    const install = fakeInstallSettings({ tunnel: { provider: 'cloudflared' }, public_base_url: FIRST });
    const cloudflared = fakeProvider('cloudflared', [FIRST]);
    const hook = tunnelStartHook({
      install: install.port,
      local: () => LOCAL,
      cloudflared: async () => cloudflared.provider,
      rebind: createRebindRegistry(),
    });
    await hook.start();
    await hook.stop();
    expect(install.audit).toEqual([]);
  });
});
