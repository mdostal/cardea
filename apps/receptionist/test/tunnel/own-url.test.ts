import { describe, expect, it } from 'vitest';
import { ownUrlProvider, validateOwnUrl } from '../../src/tunnel/own-url.js';
import { TunnelError } from '../../src/tunnel/port.js';

describe('S1.89 own public address', () => {
  it('https only, no credentials, query or fragment', () => {
    const rejected: Array<[string, RegExp]> = [
      ['http://a.example.com', /must use https/],
      ['https://user:pw@a.example.com', /must not contain credentials/],
      ['https://a.example.com/?x=1', /must not contain a query/],
      ['https://a.example.com/#part', /must not contain a fragment/],
      ['https://a.example.com/?', /must not contain a query/],
      ['a.example.com', /must be an absolute https URL/],
    ];
    for (const [input, rule] of rejected) {
      expect(() => validateOwnUrl(input), input).toThrow(TunnelError);
      expect(() => validateOwnUrl(input), input).toThrow(rule);
    }

    expect(validateOwnUrl('https://a.example.com')).toBe('https://a.example.com');
    expect(validateOwnUrl('https://a.example.com/cardea/')).toBe('https://a.example.com/cardea');
  });

  it('the provider returns the address and has nothing to stop', async () => {
    const handle = await ownUrlProvider('https://a.example.com/').start({ host: '127.0.0.1', port: 1 });

    expect(handle.publicUrl).toBe('https://a.example.com');
    await handle.stop();
    await handle.stop();
  });
});
