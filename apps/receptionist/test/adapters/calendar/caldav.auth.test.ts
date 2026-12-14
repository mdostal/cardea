// J3.54: a refused account and a server that answers with an error page are a fixed reason each, with no
// word of the server's, and the doctor says what to do about them.
import { Secret } from '@cardea/conversation';
import { afterEach, expect, it } from 'vitest';
import { type CalendarHome, calendarHome } from '../../meetings/service-rig.js';
import { MINUTE } from '../../meetings/store-rig.js';
import type { FakeCalendarBehavior } from '../../support/fake-calendar.js';
import { SLUG } from '../../support/fake-providers.js';
import { caldavRig, failure, signal, WINDOW } from './caldav-rig.js';

let h: CalendarHome | undefined;
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const close of closing.splice(0)) await close();
});

const SAID = 'MARKER-SERVER-TEXT-31';

it('authentication failures are plain', { timeout: 60_000 }, async () => {
  const { server, reader } = await caldavRig();
  closing.push(() => server.close());
  const page = (status: number, contentType = 'text/html'): FakeCalendarBehavior => ({
    status,
    contentType,
    body: `<html>${SAID}</html>`,
  });

  // A wrong password, by the server's own check.
  const wrong = reader({ password: async () => Secret.of('another-password') });
  expect((await failure(wrong.list(WINDOW, signal()))).reason).toBe('unauthorised');
  expect((await failure(wrong.calendars(signal()))).reason).toBe('unauthorised');

  for (const [behavior, reason] of [
    // A password that is no longer valid.
    [page(401), 'unauthorised'],
    [page(403), 'unauthorised'],
    // Error pages, also one that says it is fine, an answer in XML that is not a DAV answer, and one that breaks off.
    [page(500), 'provider_error'],
    [page(404), 'provider_error'],
    [page(200), 'provider_error'],
    [page(207), 'provider_error'],
    [{ status: 207, contentType: 'application/xml', body: `<error>${SAID}</error>` }, 'provider_error'],
    [{ status: 207, contentType: 'application/xml', body: `<d:multistatus xmlns:d="DAV:"><${SAID}` }, 'provider_error'],
    [
      {
        status: 207,
        contentType: 'application/xml',
        body: `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/${SAID}</d:href><d:status>HTTP/1.1 403 ${SAID}</d:status></d:response></d:multistatus>`,
      },
      'provider_error',
    ],
  ] as const) {
    server.setBehavior(behavior);
    for (const read of [() => reader().list(WINDOW, signal()), () => reader().calendars(signal())]) {
      const failed = await failure(read());
      expect(failed.reason).toBe(reason);
      expect(failed.said).not.toContain(SAID);
    }
  }

  // Both reach the operator through the doctor, with what to do.
  h = await calendarHome();
  const service = await h.open();
  for (const [reason, says, fix] of [
    ['unauthorised', 'refused the user name or the password', `cardea settings wizard ${SLUG} calendar`],
    ['provider_error', 'answered with an error', `cardea meetings sync ${SLUG}`],
  ] as const) {
    h.calendar.failure = reason;
    await h.pass(20 * MINUTE);
    const { data } = (await service.call('doctor.run', {})).body;
    const findings = Object.values(data).flat() as { level: string; message?: string; fix?: string }[];
    const finding = findings.find(({ message }) => message?.includes('calendar: not read since'));
    expect(finding).toMatchObject({ level: 'fail' });
    expect(finding?.message).toContain(`(${reason})`);
    expect(finding?.message).toContain(says);
    expect(finding?.fix).toContain(fix);
  }
});
