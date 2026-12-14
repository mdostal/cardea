// D4.2: three-page window with a second page that fails once (retried) and then keeps failing (`complete: false`).
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CALCOM_API_VERSION } from '../../../src/adapters/calendar/calcom/index.js';
import { calcomBooking, calcomReader, type FakeCalcom, fakeCalcom } from '../../support/fake-calcom-calendar.js';
import { failure, signal, WINDOW } from './caldav-rig.js';

const uid = (n: number) => `booking-000${n}@example.com`;
const at = (n: number) => `2026-12-15T1${n}:00:00Z`;
const uids = (events: readonly { uid: string }[]) => events.map((e) => e.uid);

let calcom: FakeCalcom;
beforeEach(async () => {
  calcom = await fakeCalcom(
    [1, 2, 3, 4, 5].map((n) => calcomBooking(uid(n), at(n))),
    { pageSize: 2 },
  );
});
afterEach(() => calcom.close());

it('retries a transient 5xx/429 on page 2 once, then returns partial window with complete: false when it keeps failing', async () => {
  const reader = calcomReader(calcom);

  // First read: page 1 ok, page 2 fails once with 503 then succeeds on retry, page 3 ok.
  calcom.pageAnswers = [undefined, { status: 503, body: 'Service Unavailable' }, undefined, undefined];
  const first = await reader.list(WINDOW, signal());
  expect(first).toMatchObject({ complete: true, skipped: 0 });
  expect(uids(first.events)).toEqual([1, 2, 3, 4, 5].map(uid));

  expect(calcom.apiVersions.length).toBeGreaterThanOrEqual(4);
  for (const version of calcom.apiVersions) {
    expect(version).toBe(CALCOM_API_VERSION);
  }

  // Second read: page 1 ok, page 2 fails with 429 and fails again on retry -> returns page 1 with complete: false.
  calcom.pageAnswers = [
    undefined,
    { status: 429, body: 'Too Many Requests' },
    { status: 429, body: 'Too Many Requests' },
  ];
  const second = await reader.list(WINDOW, signal());
  expect(second.complete).toBe(false);
  expect(second.skipped).toBe(0);
  expect(uids(second.events)).toEqual([1, 2].map(uid));
});

it('fails the read when the first page fails or does not match the schema', async () => {
  const reader = calcomReader(calcom);

  // 401 -> unauthorised (no retry)
  calcom.pageAnswers = [{ status: 401, body: 'Unauthorized' }];
  expect((await failure(reader.list(WINDOW, signal()))).reason).toBe('unauthorised');

  // 500 twice -> provider_error
  calcom.pageAnswers = [{ status: 500 }, { status: 500 }];
  expect((await failure(reader.list(WINDOW, signal()))).reason).toBe('provider_error');

  // 429 twice -> provider_error
  calcom.pageAnswers = [{ status: 429 }, { status: 429 }];
  expect((await failure(reader.list(WINDOW, signal()))).reason).toBe('provider_error');

  // Schema mismatch -> provider_error (never a guess)
  calcom.pageAnswers = [
    { status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', items: [] }) },
  ];
  expect((await failure(reader.list(WINDOW, signal()))).reason).toBe('provider_error');
});
