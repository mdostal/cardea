// S10.14 — Incremental syncToken polling (30-60 s) and 410 Gone full-resync without duplicate joins.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONCIERGE_JOIN_BEFORE_SECONDS,
  createGoogleIncrementalSync,
  GOOGLE_CALENDARS_URL,
  GOOGLE_TOKEN_URL,
} from '../../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../../src/adapters/calendar/ics-feed/index.js';
import { findCalendarWriteMethod } from '../../../src/contracts/calendar.js';
import type { JoinRules } from '../../../src/meetings/rules.js';
import { createCalendarSync } from '../../../src/meetings/sync.js';
import { meetingsOf } from '../../../src/settings/schema.js';
import { meetingStore } from '../../meetings/store-rig.js';
import { startFakeCalendarServer } from '../../support/fake-calendar.js';
import { CLIENT_ID, googleEvent } from '../../support/fake-google-calendar.js';

const NOW = Date.parse('2026-12-15T10:00:00.000Z');
const START_ONE = '2026-12-15T10:30:00.000Z';
const START_TWO = '2026-12-15T11:00:00.000Z';

const rules: JoinRules = {
  settings: {
    ...meetingsOf({}),
    select: 'attendee',
    invite_address: 'concierge+alpha@example.com',
    auto_join: 'anyone',
    join_before_seconds: CONCIERGE_JOIN_BEFORE_SECONDS,
  },
  countries: ['US'],
  wayIn: () => 'usable',
  notesByPhone: false,
  takesLastCall: () => false,
  notesPossible: false,
  forNotes: () => undefined,
  operatorAddresses: [],
};

describe('S10.14: incremental syncToken polling and 410 Gone resync', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it('clamps pollIntervalMs to 30-60 s and exposes a read-only CalendarReader view', () => {
    const base = {
      settings: { clientId: CLIENT_ID, calendar: 'primary' },
      clientSecret: async () => Secret.of('s'),
      refreshToken: async () => Secret.of('r'),
    };
    expect(createGoogleIncrementalSync({ ...base, pollIntervalMs: 5_000 }).pollIntervalMs).toBe(30_000);
    expect(createGoogleIncrementalSync({ ...base, pollIntervalMs: 45_000 }).pollIntervalMs).toBe(45_000);
    expect(createGoogleIncrementalSync({ ...base, pollIntervalMs: 120_000 }).pollIntervalMs).toBe(60_000);
    expect(findCalendarWriteMethod(createGoogleIncrementalSync(base).asReader())).toBeUndefined();
  });

  it('passes syncToken on subsequent polls and handles 410 Gone with a clean full resync and zero duplicate joins', async () => {
    const server = await startFakeCalendarServer();
    closers.push(() => server.close());

    const seenQueries: URLSearchParams[] = [];
    const ev1 = googleEvent('meeting-1@example.com', START_ONE, {
      attendees: [{ email: 'concierge+alpha@example.com' }],
      hangoutLink: 'https://meet.google.com/aaa-bbbb-ccc',
    });
    const ev2 = googleEvent('meeting-2@example.com', START_TWO, {
      attendees: [{ email: 'concierge+alpha@example.com' }],
      hangoutLink: 'https://meet.google.com/ddd-eeee-fff',
    });

    let call = 0;
    server.setBehavior({
      answer({ method, path, authorization }) {
        const url = new URL(path, 'http://127.0.0.1');
        if (method === 'POST' && url.pathname === '/token') {
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ access_token: 'sync-access-token', expires_in: 3599 }),
          };
        }
        if (authorization !== 'Bearer sync-access-token') {
          return { status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) };
        }
        if (method === 'GET' && url.pathname === '/calendar/v3/calendars/primary/events') {
          seenQueries.push(url.searchParams);
          call += 1;
          if (call === 1) {
            // Poll 1: full sync -> returns ev1 + sync-token-1
            return {
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ items: [ev1], nextSyncToken: 'sync-token-1' }),
            };
          }
          if (call === 2) {
            // Poll 2: incremental sync with sync-token-1 -> returns only delta ev2 + sync-token-2
            return {
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ items: [ev2], nextSyncToken: 'sync-token-2' }),
            };
          }
          if (call === 3) {
            // Poll 3: sync-token-2 expired -> 410 Gone
            return {
              status: 410,
              contentType: 'application/json',
              body: JSON.stringify({ error: { code: 410, message: 'Sync token is no longer valid' } }),
            };
          }
          // Poll 3 fallback: clean full resync -> returns ev1 + ev2 + sync-token-3
          return {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ items: [ev1, ev2], nextSyncToken: 'sync-token-3' }),
          };
        }
        return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not found' }) };
      },
    });

    const fetchImpl: FetchLike = (input, init) => {
      const url = String(input);
      if (url !== GOOGLE_TOKEN_URL && !url.startsWith(GOOGLE_CALENDARS_URL)) {
        throw new Error(`unexpected URL: ${url}`);
      }
      const { pathname, search } = new URL(url);
      return server.fetchImpl(new URL(pathname + search, server.url), init);
    };

    const inc = createGoogleIncrementalSync({
      settings: { clientId: CLIENT_ID, calendar: 'primary' },
      clientSecret: async () => Secret.of('secret'),
      refreshToken: async () => Secret.of('refresh'),
      pollIntervalMs: 30_000,
      fetchImpl,
      now: () => NOW,
    });

    const window = {
      from: new Date(NOW).toISOString(),
      to: new Date(NOW + 24 * 60 * 60_000).toISOString(),
    };
    const signal = AbortSignal.timeout(5_000);

    // Poll 1: full sync
    const p1 = await inc.poll(window, signal);
    expect(p1.mode).toBe('full');
    expect(p1.syncToken).toBe('sync-token-1');
    expect(p1.events.map((e) => e.uid)).toEqual(['meeting-1@example.com']);
    expect(seenQueries[0]?.get('syncToken')).toBeNull();
    expect(seenQueries[0]?.get('timeMin')).toBe(window.from);

    // Poll 2: incremental sync passes syncToken and no timeMin/timeMax
    const p2 = await inc.poll(window, signal);
    expect(p2.mode).toBe('incremental');
    expect(p2.syncToken).toBe('sync-token-2');
    expect(p2.events.map((e) => e.uid).sort()).toEqual(['meeting-1@example.com', 'meeting-2@example.com']);
    expect(seenQueries[1]?.get('syncToken')).toBe('sync-token-1');
    expect(seenQueries[1]?.get('timeMin')).toBeNull();

    // Feed into CalendarSync and trigger Poll 3 (410 Gone -> clean full resync).
    let clock = NOW;
    const { store } = await meetingStore(() => clock);

    const calSync = createCalendarSync({
      reader: async () => inc.asReader(),
      store,
      rules: async () => rules,
      publish: () => {},
      report: async () => {},
      now: () => clock,
    });

    // Run sync: hits 410 Gone on sync-token-2, falls back to full resync -> sync-token-3.
    const outcome1 = await calSync.run();
    expect(outcome1.ok).toBe(true);
    expect(inc.syncToken()).toBe('sync-token-3');
    expect(seenQueries[2]?.get('syncToken')).toBe('sync-token-2');
    expect(seenQueries[3]?.get('syncToken')).toBeNull();
    expect(seenQueries[3]?.get('timeMin')).not.toBeNull();

    // Advance clock past SYNC_MIN_INTERVAL_MS and run again; no duplicate meetings created.
    clock += 30_000;
    const outcome2 = await calSync.run();
    expect(outcome2.ok).toBe(true);
    const stored = await store.invitations(new Date(NOW).toISOString());
    expect(stored.map((m) => m.eventUid).sort()).toEqual(['meeting-1@example.com', 'meeting-2@example.com']);
  });
});
