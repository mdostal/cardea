import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { removeReceptionist } from '../../src/lifecycle/remove.js';
import { makeScratchTracker, seedReceptionist, writeSecretsEnv } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

describe('receptionist.remove secrets (M5.84)', () => {
  it('secrets are kept unless purged, shared ones always', async () => {
    const home = scratch('cardea-m584-home-') as HomePath;
    const alpha = await seedReceptionist(home, 'alpha');
    const beta = await seedReceptionist(home, 'beta');
    const gamma = await seedReceptionist(home, 'gamma');

    const secretsPath = writeSecretsEnv(home, [
      'CARDEA_OPERATOR_TOKEN=tok-keep',
      'CARDEA_ALPHA_LLM_API_KEY=alpha-only-secret',
      'CARDEA_BETA_LLM_API_KEY=beta-only-secret',
      'CARDEA_GAMMA_LLM_API_KEY=gamma-only-secret',
    ]);

    // 1. Without --purge-secrets: alpha's secret stays and is listed as kept.
    const keptRun = await removeReceptionist(home, {
      slug: alpha.slug,
      via: 'cli',
      now: true,
      purgeSecrets: false,
    });
    expect(keptRun.ok).toBe(true);
    if (!keptRun.ok) return;
    expect(keptRun.secretsPurged).toEqual([]);
    expect(keptRun.secretsKept).toContain('CARDEA_ALPHA_LLM_API_KEY');
    expect(readFileSync(secretsPath, 'utf8')).toContain('CARDEA_ALPHA_LLM_API_KEY=alpha-only-secret');

    // 2. With --purge-secrets: beta's unshared secret is removed, gamma's and operator token stay.
    const purgedRun = await removeReceptionist(home, {
      slug: beta.slug,
      via: 'cli',
      now: true,
      purgeSecrets: true,
    });
    expect(purgedRun.ok).toBe(true);
    if (!purgedRun.ok) return;
    expect(purgedRun.secretsPurged).toContain('CARDEA_BETA_LLM_API_KEY');
    const afterText = readFileSync(secretsPath, 'utf8');
    expect(afterText).not.toContain('CARDEA_BETA_LLM_API_KEY');
    expect(afterText).toContain('CARDEA_GAMMA_LLM_API_KEY=gamma-only-secret');
    expect(afterText).toContain('CARDEA_OPERATOR_TOKEN=tok-keep');
    void gamma;
  });
});
