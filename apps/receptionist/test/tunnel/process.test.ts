import { afterEach, describe, expect, it, vi } from 'vitest';
import { childEnvironment } from '../../src/tunnel/cloudflared.js';
import { fakeCloudflared, isAlive, LOCAL } from '../support/fake-tunnel.js';

const ADDRESS = 'https://process-sample-words.trycloudflare.com';

describe('S1.87 cloudflared process', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('stop is idempotent', async () => {
    const fake = fakeCloudflared([{ url: ADDRESS, grandchild: true }]);
    const handle = await fake.provider.start(LOCAL);
    const [start] = fake.starts();
    expect(isAlive(start?.grandchild as number)).toBe(true);

    await handle.stop();
    await handle.stop();

    // The whole process group ends, the grandchild included, and nothing is restarted.
    await vi.waitFor(() => expect(isAlive(start?.grandchild as number)).toBe(false), { timeout: 2_000 });
    expect(isAlive(start?.pid as number)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.starts()).toHaveLength(1);
  });

  it('minimal environment', async () => {
    vi.stubEnv('CARDEA_OPERATOR_TOKEN', 'poisoned-operator-token');
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'poisoned-carrier-secret');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'poisoned-cloud-secret');
    vi.stubEnv('TUNNEL_TOKEN', 'poisoned-tunnel-token');
    vi.stubEnv('OPENAI_API_KEY', 'poisoned-model-key');
    const fake = fakeCloudflared([{ url: ADDRESS }]);

    const handle = await fake.provider.start(LOCAL);
    await handle.stop();

    const [start] = fake.starts();
    // macOS may add its own __CF_* variables inside the child; nothing else beyond what Cardea passes.
    const seen = (start?.env ?? []).filter((key) => !key.startsWith('__CF'));
    expect(seen.sort()).toEqual(Object.keys(childEnvironment(fake.dir)).sort());
    expect(seen.some((key) => /TOKEN|SECRET|KEY|PASSWORD/i.test(key))).toBe(false);
    expect(childEnvironment(fake.dir).HOME).toBe(fake.dir);
  });
});
