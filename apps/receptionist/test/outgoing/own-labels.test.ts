// What Cardea itself writes of days and times has to be read by the check of dates (s46-dates): a label it cannot read
// would hold every message that offers a time.
import { expect, it } from 'vitest';
import { formatBookedLine, formatChoiceLine, formatOfferLine, formatSlotTime } from '../../src/booking/format.js';
import { instantOf, readDates } from '../../src/outgoing/date-words.js';
import { segmentLabel } from '../../src/policy/slots.js';

const NOW = Date.parse('2026-03-02T10:00:00.000Z');
const CENTRAL = 'America/Chicago';
const zones = [CENTRAL, 'America/New_York', 'Europe/Berlin', 'Asia/Dubai', 'Asia/Kolkata', 'Europe/London', 'UTC'];
const starts = [
  '2026-03-10T14:00:00.000Z',
  '2026-03-12T19:30:00.000Z',
  '2026-04-02T22:45:00.000Z',
  '2026-03-11T04:30:00.000Z',
];

it.each(zones.flatMap((zone) => starts.map((start) => [zone, start] as const)))('%s %s', (zone, start) => {
  const at = Date.parse(start);
  const labels = [
    `Would ${segmentLabel(at, at + 1_800_000, zone)} work?`,
    `Would ${segmentLabel(at, at + 1_800_000, zone, 'Asia/Dubai')} work?`,
    `Would ${formatSlotTime(start, zone)} work?`,
    formatOfferLine([{ start }], zone),
    formatBookedLine(start, zone),
  ];
  for (const text of labels) {
    const { mentions, odd, foreign } = readDates(text, NOW, zone);
    expect([text, odd, foreign]).toEqual([text, [], false]);
    expect(mentions.length, text).toBeGreaterThan(0);
    for (const one of mentions)
      expect(instantOf(one.from as number, one.time?.from as number, one.time?.zone ?? zone), text).toBe(at);
  }
});

it('the first day of a screener call', () => {
  expect(readDates('A short call is possible from Mon Mar 9.', NOW, CENTRAL)).toMatchObject({
    odd: [],
    foreign: false,
    mentions: [{}],
  });
});

it('a whole sentence names its zone, also where that is not the zone of the receptionist', () => {
  const start = '2026-03-12T19:30:00.000Z';
  for (const zone of ['America/New_York', 'Europe/Berlin', 'America/Los_Angeles', 'UTC', 'Asia/Dubai', 'Asia/Kolkata'])
    for (const text of [formatBookedLine(start, zone), formatOfferLine([{ start }], zone)]) {
      const { mentions, odd } = readDates(text, NOW, CENTRAL);
      if (odd.length > 0) continue; // Said not to be sure: held, never read in another zone.
      expect(mentions, text).toHaveLength(1);
      for (const one of mentions)
        expect(instantOf(one.from as number, one.time?.from as number, one.time?.zone ?? CENTRAL), text).toBe(
          Date.parse(start),
        );
    }
});

it('a choice of two times on one day', () => {
  const { mentions, odd } = readDates(
    formatChoiceLine([{ start: '2026-03-04T18:00:00.000Z' }, { start: '2026-03-04T20:00:00.000Z' }], CENTRAL),
    NOW,
    CENTRAL,
  );
  expect(odd).toEqual([]);
  expect(mentions.map(({ time }) => time?.from)).toEqual([720, 840]);
  expect(new Set(mentions.map(({ from }) => from)).size).toBe(1);
});
