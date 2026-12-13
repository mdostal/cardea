import { describe, expect, it } from 'vitest';
import { publicEndpointFindings } from '../../src/core/doctor-public.js';

describe('S1.76 doctor: the public address', () => {
  it('public base url finding', () => {
    const routedAdapters = ['channel.fake'];

    // No adapter declares routes: nothing to say, whatever the setting holds.
    expect(publicEndpointFindings({ routedAdapters: [] })).toEqual([]);
    expect(publicEndpointFindings({ routedAdapters: [], publicBaseUrl: 'http://example.test' })).toEqual([]);

    for (const publicBaseUrl of [undefined, '', '   ']) {
      const [finding, ...rest] = publicEndpointFindings({ routedAdapters, publicBaseUrl });
      expect(rest).toEqual([]);
      expect(finding).toMatchObject({ id: 'public.base_url', level: 'warn' });
      expect(finding?.message).toMatch(/public_base_url is not set/);
      expect(finding?.message).toContain('channel.fake');
      expect(finding?.fix).toMatch(/setup wizard/);
    }

    for (const publicBaseUrl of [
      'http://example.test',
      'ws://example.test',
      'example.test',
      'not a url',
      'ftp://example.test/x',
    ]) {
      const [finding, ...rest] = publicEndpointFindings({ routedAdapters, publicBaseUrl });
      expect(rest).toEqual([]);
      expect(finding, publicBaseUrl).toMatchObject({ id: 'public.base_url', level: 'warn' });
      expect(finding?.message).toMatch(/public_base_url is not an https address/);
      expect(finding?.fix).toMatch(/setup wizard/);
      // The address itself is not repeated.
      expect(JSON.stringify(finding)).not.toContain('example.test');
    }

    for (const publicBaseUrl of ['https://example.test', 'https://example.test/base/', ' https://example.test ']) {
      expect(publicEndpointFindings({ routedAdapters, publicBaseUrl })).toEqual([
        { id: 'public.base_url', level: 'ok', message: 'public_base_url is an https address.' },
      ]);
    }
  });
});
