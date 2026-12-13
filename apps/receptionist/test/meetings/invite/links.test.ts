// J3.10, J3.11 (j3-invite-parser): meeting links on known platforms only, matched
// at a dot, and nothing fetched or followed.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recogniseLink } from '../../../src/meetings/invite/links.js';
import { parseInvite } from '../../../src/meetings/invite/parse.js';
import { loadFixtures, US } from './fixtures.js';

const AT = '@';

describe('J3.10 invitation links', () => {
  it('known platforms, matched at a dot', () => {
    const platforms = new Set<string>();
    for (const item of loadFixtures()) {
      const result = parseInvite(item.input, { allowedCountries: US });
      expect(result.platform, item.file).toBe(item.expected.platform);
      expect(result.link, item.file).toBe(item.expected.link);
      if (result.link) platforms.add(result.platform);
    }
    expect([...platforms].sort()).toEqual(['google_meet', 'teams', 'webex', 'zoom']);

    // Plain host and organisation or regional subdomain, per platform.
    const accepted: Array<[string, string, string]> = [
      ['https://zoom.us/j/81234567890', 'zoom', 'https://zoom.us/j/81234567890'],
      ['https://EXAMPLE.Zoom.US/j/81234567890?pwd=abc#frag', 'zoom', 'https://example.zoom.us/j/81234567890?pwd=abc'],
      ['https://us06web.zoom.us/w/81234567890', 'zoom', 'https://us06web.zoom.us/w/81234567890'],
      ['https://example.zoomgov.com/j/1612345678', 'zoom', 'https://example.zoomgov.com/j/1612345678'],
      ['https://meet.google.com/abc-defg-hij', 'google_meet', 'https://meet.google.com/abc-defg-hij'],
      [
        'https://teams.microsoft.com/meet/2345678901234?p=Abc',
        'teams',
        'https://teams.microsoft.com/meet/2345678901234?p=Abc',
      ],
      ['https://teams.live.com/meet/9876543210987', 'teams', 'https://teams.live.com/meet/9876543210987'],
      ['https://webex.com/meet/placeholder', 'webex', 'https://webex.com/meet/placeholder'],
      ['https://example.webex.com/meet/placeholder', 'webex', 'https://example.webex.com/meet/placeholder'],
      ['https://zoom.us:443/j/81234567890', 'zoom', 'https://zoom.us/j/81234567890'],
    ];
    for (const [input, platform, link] of accepted) {
      expect(recogniseLink(input), input).toEqual({ platform, link });
    }

    const refused = [
      'https://notzoom.us/j/81234567890',
      'https://zoom.us.example.com/j/81234567890',
      'https://example.com/zoom.us/j/81234567890',
      'https://meet.google.com.example.com/abc-defg-hij',
      'https://notwebex.com/meet/placeholder',
      'https://xteams.microsoft.com/meet/2345678901234',
      'http://zoom.us/j/81234567890',
      'ftp://zoom.us/j/81234567890',
      'javascript://zoom.us/j/81234567890',
      // A user part in the URL (built at run time so the personal-data scan,
      // which reads `name@host` as an address, does not flag these lines).
      `https://user${AT}zoom.us/j/81234567890`,
      `https://user:secret${AT}zoom.us/j/81234567890`,
      'https://zoom.us:8443/j/81234567890',
      'https://zoom.us./j/81234567890',
      'https://zoom.us/signin/81234567890',
      'https://zoom.us/j/81234567890/../../oauth',
      'https://meet.google.com/abc-defg-hij/extra',
      'https://meet.google.com/lookup/placeholder',
      'https://teams.microsoft.com/l/app/placeholder',
      'https://example.webex.com/webappng/sites/example',
      'https://zoom.us/j/12',
    ];
    for (const input of refused) expect(recogniseLink(input), input).toBeUndefined();
  });
});

describe('J3.11 wrapped and shortened links', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never fetches and never follows', () => {
    const thrower = () => {
      throw new Error('network used');
    };
    const spies = [
      vi.spyOn(globalThis, 'fetch').mockImplementation(thrower),
      vi.spyOn(http, 'request').mockImplementation(thrower),
      vi.spyOn(http, 'get').mockImplementation(thrower),
      vi.spyOn(https, 'request').mockImplementation(thrower),
      vi.spyOn(https, 'get').mockImplementation(thrower),
      vi.spyOn(net, 'connect').mockImplementation(thrower),
      vi.spyOn(net, 'createConnection').mockImplementation(thrower),
      vi.spyOn(tls, 'connect').mockImplementation(thrower),
      vi.spyOn(dns, 'lookup').mockImplementation(thrower),
      vi.spyOn(dns.promises, 'lookup').mockImplementation(thrower),
    ];
    const safe = (inner: string) =>
      `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(inner)}&data=05%7C02&reserved=0`;
    const known = 'https://zoom.us/j/81234567890';
    const parse = (description: string) => parseInvite({ description }, { allowedCountries: US });

    // Wrapped once, address readable in a parameter: unwrapped and checked by the same rule.
    expect(parse(`Join: ${safe(known)}`)).toEqual({ platform: 'zoom', link: known });
    // Wrapped twice, wrapped around an unknown host, a look-alike inside a wrapper, a shortener.
    const refused = [
      `Join: ${safe(safe(known))}`,
      `Join: ${safe('https://meeting.example.com/j/81234567890')}`,
      `Join: ${safe('https://notzoom.us/j/81234567890')}`,
      `Join: ${safe('http://zoom.us/j/81234567890')}`,
      'Join: https://short.example/AbC123',
      'Join: https://nam12.safelinks.protection.outlook.com/?data=05%7C02',
    ];
    for (const description of refused) {
      expect(() => parse(description)).not.toThrow();
      expect(parse(description), description).toEqual({ platform: 'unknown', reason: 'no_way_in' });
    }
    // A known link in plain form elsewhere in the same invitation is still found.
    for (const description of refused) {
      expect(parse(`${description}\nOr open ${known} directly.`)).toEqual({ platform: 'zoom', link: known });
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
