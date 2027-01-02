import { describe, expect, it } from 'vitest';
import type { Reachability } from '../../src/tunnel/check.js';
import {
  type PublicAddressAnswer,
  parsePublicAddressAnswer,
  runPublicAddressStep,
} from '../../src/wizard/steps/public-address.js';
import { fakeInstallSettings, fakeProvider } from '../support/fake-tunnel-seams.js';

const LOCAL = { host: '127.0.0.1', port: 18080 };

function rejects(answer: unknown): string {
  try {
    parsePublicAddressAnswer(answer);
  } catch (error) {
    return (error as Error).message;
  }
  return 'accepted';
}

describe('S1.92 wizard public-address step', () => {
  it('public address step with two providers', async () => {
    const install = fakeInstallSettings();
    const fixed = fakeProvider('tailscale', ['https://desk.example.test']);
    const own = fakeProvider('own_url', ['https://a.example.com']);
    const chosen: PublicAddressAnswer['provider'][] = [];
    const checked: string[] = [];
    const said: string[] = [];
    const deps = {
      local: LOCAL,
      provider: async (answer: PublicAddressAnswer) => {
        chosen.push(answer.provider);
        return answer.provider === 'tailscale' ? fixed.provider : own.provider;
      },
      install: install.port,
      say: (text: string) => void said.push(text),
      check: async (url: string): Promise<Reachability> => {
        checked.push(url);
        // A fresh address answers on the second poll, as real ones do after a few seconds.
        return checked.length === 1
          ? { outcome: 'unreachable', reason: 'no answer within 5000 ms' }
          : { outcome: 'reachable' };
      },
      pollMs: 1,
    };

    const first = await runPublicAddressStep({ provider: 'tailscale' }, deps);
    expect(first.publicUrl).toBe('https://desk.example.test');
    expect(install.doc).toEqual({ tunnel: { provider: 'tailscale' }, public_base_url: first.publicUrl });
    expect(fixed.starts).toEqual([LOCAL]);
    expect(fixed.handles[0]?.stopped).toBe(0);

    const second = await runPublicAddressStep({ provider: 'own_url', url: 'https://a.example.com/' }, deps);
    expect(second.publicUrl).toBe('https://a.example.com');
    expect(install.doc).toEqual({ tunnel: { provider: 'own_url' }, public_base_url: 'https://a.example.com' });
    expect(chosen).toEqual(['tailscale', 'own_url']);
    expect(checked).toEqual([first.publicUrl, first.publicUrl, second.publicUrl]);
    expect(said).toContain(`Public address: ${first.publicUrl}`);

    // The answers file accepts only the two providers, and own_url only with an https address.
    expect(rejects({ provider: 'ngrok' })).toContain('public_address.provider must be one of: tailscale, own_url');
    expect(rejects({ provider: 'tailscale', url: 'https://a.example.com' })).toMatch(/^Invalid public address answer/);
    // What versions before 0.1.3 called the changing link is not an answer any more (D264).
    expect(rejects({ provider: 'cloudflared' })).toContain(
      'public_address.provider must be one of: tailscale, own_url',
    );
    expect(rejects({ provider: 'own_url' })).toMatch(/^Invalid public address answer/);
    expect(rejects({ provider: 'own_url', url: 'http://a.example.com' })).toContain(
      'The public address must use https',
    );
  });

  it('an address that never answers is not stored and the tunnel is stopped', async () => {
    const install = fakeInstallSettings();
    const fixed = fakeProvider('tailscale', ['https://desk.example.test']);
    const attempt = runPublicAddressStep(
      { provider: 'tailscale' },
      {
        local: LOCAL,
        provider: async () => fixed.provider,
        install: install.port,
        say: () => {},
        check: async () => ({ outcome: 'wrong_service', status: 502 }),
        reachableWithinMs: 20,
        pollMs: 1,
      },
    );
    await expect(attempt).rejects.toThrow(
      /not reachable: another service answered \(HTTP 502\)\. Nothing was stored\. Check that it forwards/,
    );
    expect(install.doc).toEqual({});
    expect(install.audit).toEqual([]);
    expect(fixed.handles[0]?.stopped).toBe(1);
  });

  it.todo('public address step runs inside the wizard plan runner (needs f6-wizard-plan-runner on dev)');
});
