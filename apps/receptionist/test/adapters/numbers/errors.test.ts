// S1.82: carrier failures are named NumbersErrors and carry no credential in any message or log line.
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NumbersError, type NumbersErrorKind } from '../../../src/contracts/numbers.js';
import { SENTINEL_SID, SENTINEL_TOKEN } from '../../support/fake-twilio-http.js';
import { twilioOverFake } from './helpers.js';

afterEach(() => vi.restoreAllMocks());

const CASES: [string, number, NumbersErrorKind][] = [
  ['auth', 401, 'auth'],
  ['not found', 404, 'not_found'],
  ['quota', 429, 'quota'],
  ['unavailable', 503, 'unavailable'],
];

describe('numbers.twilio errors', () => {
  it('errors are named and secret-free', async () => {
    const consoleLines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map((a) => inspect(a)).join(' '));
      });
    }
    for (const [, status, kind] of CASES) {
      const { http, numbers, logs } = twilioOverFake({ owned: [{ sid: 'PN1', phoneNumber: '+14155550100' }] });
      for (const route of ['account', 'available', 'incoming.create', 'incoming.list', 'incoming.fetch'] as const) {
        http.setError(route, { status });
      }
      const runs = [
        () => numbers.connect(),
        () => numbers.search({ country: 'US', limit: 5 }),
        () => numbers.buy('+14155550101', { e164: '+14155550101' }),
        () => numbers.list(),
        () => numbers.bind('PN1', { voiceUrl: 'https://cardea.example.com/voice' }),
      ];
      for (const run of runs) {
        const error = await run().then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(NumbersError);
        expect((error as NumbersError).kind).toBe(kind);
        const shown = [
          (error as Error).message,
          String(error),
          inspect(error),
          JSON.stringify(error),
          (error as Error).stack ?? '',
        ];
        for (const text of shown) {
          expect(text).not.toContain(SENTINEL_SID);
          expect(text).not.toContain(SENTINEL_TOKEN);
        }
        expect((error as Error).cause).toBeUndefined();
      }
      expect(logs.length).toBeGreaterThanOrEqual(runs.length);
      for (const line of [...logs, ...consoleLines]) {
        expect(line).not.toContain(SENTINEL_SID);
        expect(line).not.toContain(SENTINEL_TOKEN);
      }
    }
  });
});
