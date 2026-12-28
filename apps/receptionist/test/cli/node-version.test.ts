import { describe, expect, it } from 'vitest';
import { checkNodeVersion, MIN_NODE_VERSION } from '../../src/cli/node-version.js';

describe('checkNodeVersion', () => {
  it('names the required version when Node is below the minimum', () => {
    expect(checkNodeVersion('v22.1.0', '24.15')).toEqual({
      ok: false,
      message: 'Cardea needs Node 24.15 or newer; found 22.1.0.',
    });
  });

  it.each(['24.14.9', 'v24.14.0', '23.99.0', '8.0.0'])('rejects %s', (actual) => {
    const result = checkNodeVersion(actual, '24.15');
    expect(result.ok).toBe(false);
  });

  it.each(['24.15.0', 'v24.15.0', '24.18.1', '25.0.0', '100.1.1'])('accepts %s', (actual) => {
    expect(checkNodeVersion(actual, '24.15')).toEqual({ ok: true });
  });

  it('accepts the running Node of this test suite', () => {
    expect(checkNodeVersion(process.version, MIN_NODE_VERSION)).toEqual({ ok: true });
  });

  it('rejects a version it cannot read', () => {
    expect(checkNodeVersion('banana', '24.15')).toEqual({
      ok: false,
      message: 'Cardea needs Node 24.15 or newer; found banana.',
    });
  });

  it('matches the engines field of the application manifest', async () => {
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      engines: { node: string };
    };
    expect(manifest.engines.node).toBe(`>=${MIN_NODE_VERSION}`);
  });
});
