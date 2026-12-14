// J3.63: the provider's own conference details reach the one parser and pass its rules, as text would.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parseInvite } from '../../../src/meetings/invite/parse.js';
import { type FakeGoogle, fakeGoogle, type GoogleItem, googleEvent } from '../../support/fake-google-calendar.js';
import { googleReader, signal, WINDOW } from './google-rig.js';

const LINK = 'https://meet.google.com/abc-defg-hij';
const HERE = '+14155550100';
const ELSEWHERE = '+442079460000';
const options = { allowedCountries: ['US'] };

let google: FakeGoogle;
beforeEach(async () => {
  google = await fakeGoogle();
});
afterEach(() => google.close());

async function read(change: GoogleItem) {
  google.items = [googleEvent('event-0001@example.com', '2026-12-15T10:00:00Z', change)];
  const [event] = (await googleReader(google).list(WINDOW, signal())).events;
  if (event === undefined) throw new Error('no event');
  return {
    conference: event.conference,
    parsed: parseInvite(
      {
        ...(event.conference === undefined ? {} : { conference: event.conference }),
        location: event.text.location,
        description: event.text.description,
      },
      options,
    ),
  };
}

const details = (...entryPoints: GoogleItem[]): GoogleItem => ({ conferenceData: { entryPoints } });
const phone = (number: string, pin: string): GoogleItem => ({
  entryPointType: 'phone',
  uri: `tel:${number}`,
  label: number,
  pin,
});

it('structured conference details reach the parser', async () => {
  const text = `Join with Google Meet: ${LINK}\nOr dial: (GB) ${ELSEWHERE} PIN: 111 222 333#\n(US) ${HERE} PIN: 111 222 333#`;
  const written = await read({ description: text });
  expect(written.conference).toBeUndefined();

  const structured = await read(
    details(
      { entryPointType: 'video', uri: LINK, label: 'meet.google.com/abc-defg-hij' },
      phone(ELSEWHERE, '111222333'),
      phone(HERE, '111222333'),
      { entryPointType: 'more', uri: 'https://tel.meet/abc-defg-hij?pin=1' },
    ),
  );
  expect(structured.conference).toHaveLength(3);
  expect(structured.parsed).toEqual({
    platform: 'google_meet',
    link: LINK,
    dialIn: { e164: HERE, digits: '111222333#' },
  });
  expect(structured.parsed).toEqual(written.parsed);

  // A link on a host nobody knows is no way in, whoever says it is a conference.
  const unknown = await read(details({ entryPointType: 'video', uri: 'https://meet.example.com/abc-defg-hij' }));
  expect(unknown.conference).toHaveLength(1);
  expect(unknown.parsed).toEqual({ platform: 'unknown', reason: 'no_way_in' });
});

it('reads what another platform puts there, and the older link field', async () => {
  const zoom = 'https://example.zoom.us/j/00000000000';
  const codes = { accessCode: '000 0000 0000', passcode: '123456' };
  const own = await read(
    details({ entryPointType: 'video', uri: zoom }, { entryPointType: 'phone', uri: `tel:${HERE}`, ...codes }),
  );
  expect(own.parsed).toMatchObject({ platform: 'zoom', dialIn: { e164: HERE, digits: '00000000000#,,,,*123456#' } });

  // Digits already in the address are dialled as they are written.
  const tap = await read(
    details(
      { entryPointType: 'video', uri: zoom },
      { entryPointType: 'phone', uri: `tel:${HERE},,00000000000#`, ...codes },
    ),
  );
  expect(tap.parsed.dialIn).toEqual({ e164: HERE, digits: ',,00000000000#' });

  // A passcode with letters cannot be dialled.
  const letters = await read(details({ entryPointType: 'phone', uri: `tel:${HERE}`, passcode: 'a1b2c3' }));
  expect(letters.parsed.dialIn).toBeUndefined();

  expect((await read({ hangoutLink: LINK })).parsed).toMatchObject({ platform: 'google_meet', link: LINK });
});
