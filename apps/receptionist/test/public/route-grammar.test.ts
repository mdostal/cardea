import { createRegistry } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  findTemplate,
  MAX_ROUTE_TEMPLATES,
  parseRouteSuffix,
  publicRoutePath,
  routesViolation,
} from '../../src/public/route-grammar.js';
import { CHANNEL, routedDescriptor } from './support.js';

const hook = { kind: 'http', method: 'POST', pathSuffix: 'voice', rawBody: true } as const;
const thirteen = Array.from({ length: 13 }, (_, n) => ({ kind: 'http', method: 'GET', pathSuffix: `s${n}` }));

const REFUSED: [string, unknown][] = [
  ['a wildcard', [{ ...hook, pathSuffix: '*' }]],
  ['a wildcard inside a suffix', [{ ...hook, pathSuffix: 'voice*' }]],
  ['a slash', [{ ...hook, pathSuffix: 'voice/inbound' }]],
  ['a leading slash', [{ ...hook, pathSuffix: '/voice' }]],
  ['a parameter', [{ ...hook, pathSuffix: ':call' }]],
  ['an uppercase suffix', [{ ...hook, pathSuffix: 'Voice' }]],
  ['an empty suffix', [{ ...hook, pathSuffix: '' }]],
  ['a suffix of 33 characters', [{ ...hook, pathSuffix: 'a'.repeat(33) }]],
  ['a dot', [{ ...hook, pathSuffix: '..' }]],
  ['a percent escape', [{ ...hook, pathSuffix: 'voice%2f' }]],
  ['thirteen templates', thirteen],
  ['rawBody on a GET', [{ kind: 'http', method: 'GET', pathSuffix: 'status', rawBody: true }]],
  ['rawBody on a ws template', [{ kind: 'ws', method: 'GET', pathSuffix: 'relay', rawBody: true }]],
  ['a ws template that is not GET', [{ kind: 'ws', method: 'POST', pathSuffix: 'relay' }]],
  ['a method that is not GET or POST', [{ ...hook, method: 'DELETE' }]],
  ['a kind that is not http or ws', [{ ...hook, kind: 'tcp' }]],
  ['a key that is not part of a template', [{ ...hook, path: '/api/v1/status' }]],
  ['the same template twice', [hook, { ...hook }]],
  ['a value that is not a list', { voice: hook }],
];

const ACCEPTED: [string, unknown][] = [
  ['one raw-body webhook', [hook]],
  ['no template', []],
  ['twelve templates', thirteen.slice(0, 12)],
  ['a suffix of 32 characters', [{ ...hook, pathSuffix: 'a'.repeat(32) }]],
  ['digits and hyphens', [{ kind: 'http', method: 'GET', pathSuffix: 'status-2' }]],
  ['a socket', [{ kind: 'ws', method: 'GET', pathSuffix: 'relay' }]],
  [
    'one suffix under http and ws, and under GET and POST',
    [
      { kind: 'http', method: 'GET', pathSuffix: 'voice' },
      { kind: 'http', method: 'POST', pathSuffix: 'voice' },
      { kind: 'ws', method: 'GET', pathSuffix: 'voice' },
    ],
  ],
];

describe('S1.70 route grammar', () => {
  it('grammar table', () => {
    expect(MAX_ROUTE_TEMPLATES).toBe(12);
    for (const [what, routes] of REFUSED) {
      expect(routesViolation(routes), what).toEqual(expect.any(String));
      // The registry refuses the same value, naming the adapter.
      expect(
        () =>
          createRegistry({ capabilities: [CHANNEL], adapters: [routedDescriptor('channel.fake', () => ({}), routes)] }),
        what,
      ).toThrow(/^adapter channel\.fake: /);
    }
    for (const [what, routes] of ACCEPTED) {
      expect(routesViolation(routes), what).toBeUndefined();
      expect(
        () =>
          createRegistry({ capabilities: [CHANNEL], adapters: [routedDescriptor('channel.fake', () => ({}), routes)] }),
        what,
      ).not.toThrow();
    }
  });

  it('paths are built from a prefix the core owns, a route id and the suffix', () => {
    const id = 'abcdefghijklmnopqrstuvwxya';
    expect(publicRoutePath('http', id, 'voice')).toBe(`/hooks/${id}/voice`);
    expect(publicRoutePath('ws', id, 'relay')).toBe(`/ws/${id}/relay`);
    expect(parseRouteSuffix('voice')).toBe('voice');
    for (const bad of ['', 'Voice', 'a/b', '*', 'a'.repeat(33), undefined, 7])
      expect(parseRouteSuffix(bad)).toBeUndefined();

    // A template matches only its own kind, method and suffix.
    const routes = [hook, { kind: 'ws', method: 'GET', pathSuffix: 'relay' }] as const;
    expect(findTemplate(routes, 'http', 'POST', 'voice')).toBe(routes[0]);
    expect(findTemplate(routes, 'http', 'GET', 'voice')).toBeUndefined();
    expect(findTemplate(routes, 'ws', 'GET', 'voice')).toBeUndefined();
    expect(findTemplate(routes, 'http', 'GET', 'relay')).toBeUndefined();
    expect(findTemplate(routes, 'ws', 'GET', 'relay')).toBe(routes[1]);
  });
});
