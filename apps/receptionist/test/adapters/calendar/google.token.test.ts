// J3.61: the access token is replaced when it has run out, a permission that ended is said to have ended,
// and a token address that fails is asked once more and no more.
import { Secret } from '@cardea/conversation';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { calendarSyncFinding } from '../../../src/meetings/sync-state.js';
import { type FakeGoogle, fakeGoogle, googleEvent } from '../../support/fake-google-calendar.js';
import { asked, failure, googleReader, signal, WINDOW } from './google-rig.js';

let google: FakeGoogle;
beforeEach(async () => {
  google = await fakeGoogle([googleEvent('event-0001@example.com', '2026-12-15T10:00:00Z')]);
});
afterEach(() => google.close());

it('token refresh and its failures', async () => {
  // Used until shortly before it runs out, then replaced.
  let now = Date.parse('2026-12-14T09:00:00Z');
  const reader = googleReader(google, { now: () => now });
  const read = async () => (await reader.list(WINDOW, signal())).events.map(({ uid }) => uid);
  expect(await read()).toEqual(['event-0001@example.com']);
  expect(await read()).toHaveLength(1);
  expect(asked(google)).toEqual(['token', 'events', 'events']);
  google.access.clear();
  now += 3_600_000;
  google.server.resetCount();
  expect(await read()).toHaveLength(1);
  expect(asked(google)).toEqual(['token', 'events']);

  // Withdrawn before its time: refused once, replaced, read again.
  google.access.clear();
  google.server.resetCount();
  expect(await read()).toHaveLength(1);
  expect(asked(google)).toEqual(['events', 'token', 'events']);

  // The permission itself ended. Asked once; the doctor says how to give it again.
  google.server.resetCount();
  const ended = googleReader(google, {
    refreshToken: async () => Secret.of('example-refresh-token-of-an-ended-grant'),
  });
  expect((await failure(ended.list(WINDOW, signal()))).reason).toBe('unauthorised');
  expect(asked(google)).toEqual(['token']);
  const finding = calendarSyncFinding('studio', {
    readAt: null,
    failing: { since: '2026-12-14T09:00:00.000Z', reason: 'unauthorised' },
  });
  expect(finding?.fix).toContain('cardea settings wizard studio calendar');

  // Fails once: one more try, which works. Fails twice: no third.
  for (const [answers, reads] of [
    [1, true],
    [2, false],
  ] as const) {
    google.server.resetCount();
    google.tokenAnswers = Array.from({ length: answers }, () => ({ status: 503, body: 'try later' }));
    const result = googleReader(google).list(WINDOW, signal());
    if (reads) expect((await result).complete).toBe(true);
    else expect((await failure(result)).reason).toBe('provider_error');
    expect(asked(google)).toEqual(reads ? ['token', 'token', 'events'] : ['token', 'token']);
  }
});

it('a token that the calendar refuses again and again is replaced once', async () => {
  google.pageAnswers = [{ status: 401 }, { status: 401 }, { status: 401 }];
  expect((await failure(googleReader(google).list(WINDOW, signal()))).reason).toBe('unauthorised');
  expect(asked(google)).toEqual(['token', 'events', 'token', 'events']);
});
