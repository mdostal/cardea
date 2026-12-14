// J3.22: bounded fetch (timeout, size cap, same-host redirect refusal, https-only before request).
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createIcsFeedReader } from '../../../src/adapters/calendar/ics-feed/index.js';
import { CalendarReadError } from '../../../src/contracts/calendar.js';
import { startFakeCalendarServer } from '../../support/fake-calendar.js';

const WINDOW = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };

describe('calendar.ics-feed fetch bounds (J3.22)', () => {
  it('bounded and same-host fetch', async () => {
    const server = await startFakeCalendarServer();
    try {
      // 1. Plain http is refused BEFORE any request reaches the server.
      server.resetCount();
      const httpReader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.httpUrl),
        allowPrivate: true,
        fetchImpl: server.fetchImpl,
      });
      await expect(httpReader.list(WINDOW, AbortSignal.timeout(5_000))).rejects.toMatchObject({
        name: 'CalendarReadError',
        reason: 'insecure_url',
      });
      expect(server.requestCount).toBe(0);

      // 2. Slow server ends within timeout with reason 'timeout'.
      server.setBehavior({ delayMs: 2_000 });
      const slowReader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        timeoutMs: 120,
        fetchImpl: server.fetchImpl,
      });
      const started = Date.now();
      await expect(slowReader.list(WINDOW, AbortSignal.timeout(5_000))).rejects.toMatchObject({
        name: 'CalendarReadError',
        reason: 'timeout',
      });
      expect(Date.now() - started).toBeLessThan(1_000);

      // 3. Redirect to another host is not followed and fails with 'redirect_blocked'.
      server.setBehavior({ status: 302, redirectTo: 'https://other.example.com/evil.ics' });
      const redirectReader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        fetchImpl: server.fetchImpl,
      });
      await expect(redirectReader.list(WINDOW, AbortSignal.timeout(5_000))).rejects.toMatchObject({
        name: 'CalendarReadError',
        reason: 'redirect_blocked',
      });

      // 4. Oversized response stops at the size cap and marks complete: false.
      const prefix = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:first@example.com',
        'DTSTART:20261215T100000Z',
        'DTEND:20261215T103000Z',
        'SUMMARY:Before cap',
        'END:VEVENT',
        '',
      ].join('\r\n');
      server.setBehavior({
        streamBytes: { prefix, totalBytes: 512 * 1024, chunkSize: 4096 },
      });
      const cappedReader = createIcsFeedReader({
        getFeedUrl: async () => Secret.of(server.url),
        allowPrivate: true,
        maxBytes: 2048,
        fetchImpl: server.fetchImpl,
      });
      const capped = await cappedReader.list(WINDOW, AbortSignal.timeout(5_000));
      expect(capped.complete).toBe(false);
      expect(capped.events.map((e) => e.uid)).toContain('first@example.com');
    } finally {
      await server.close();
    }
  });
});
