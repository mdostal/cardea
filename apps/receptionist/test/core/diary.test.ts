// s46-dates (PANT-4343): every calendar of the install is asked, each once, and one that does not answer is named.
import { expect, it, onTestFinished } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { storedSettings } from '../../src/cli/services.js';
import type { CalendarReader } from '../../src/contracts/calendar.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { installDiary } from '../../src/core/diary.js';
import { createAdapterMechanism, startService } from '../../src/core/main.js';
import { createLogger } from '../../src/log/logger.js';
import { readDiary } from '../../src/outgoing/diary.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { settingsHome } from '../settings/helpers.js';

const WINDOW = { from: '2026-03-09T00:00:00.000Z', to: '2026-03-12T00:00:00.000Z' };
const SLOT = { start: '2026-03-10T19:00:00.000Z', end: '2026-03-10T19:30:00.000Z' };
const event = {
  ...SLOT,
  uid: 'u1',
  originalStart: SLOT.start,
  title: 'A private title',
  status: 'confirmed',
  organiser: { address: 'mailto:Desk@example.org' },
  attendees: [{ address: 'Riley@example.com' }],
};
const list = async () => ({ events: [event], complete: true }) as never;
const never = new AbortController().signal;

async function read(adapters: Record<string, Record<string, unknown>>) {
  const { home } = await homeWith(['studio', 'sales']);
  const warned: string[] = [];
  const runtime = {
    choose: async (slug: string, capability: string) =>
      adapters[slug]?.[capability] === undefined ? null : { adapterId: `${capability}.fake`, settings: {} },
    resolver: {
      get: async (slug: string, capability: string) => {
        const instance = adapters[slug]?.[capability];
        if (instance === 'broken') throw new Error('no key');
        return { ok: true, instance };
      },
    },
  } as unknown as HomeRuntime;
  const parts = await installDiary({
    home,
    runtime: () => runtime,
    slugs: async () => ['studio', 'sales'] as Slug[],
    warn: (slug) => void warned.push(slug),
  })(WINDOW, never);
  return { parts, warned };
}

it('gives the busy times and who is in a meeting, and never a title', async () => {
  const { parts } = await read({ studio: { calendar: { list } } });
  expect(parts).toEqual([
    {
      name: 'the calendar of studio (calendar.fake)',
      busy: [SLOT],
      meetings: [{ ...SLOT, people: ['riley@example.com', 'desk@example.org'] }],
    },
  ]);
  expect(JSON.stringify(parts)).not.toContain('private');
});

it('one calendar two receptionists use, or that books as well, is read once', async () => {
  let asked = 0;
  const reader: CalendarReader = {
    source: 'google:primary',
    list,
    busy: async () => {
      asked++;
      return { intervals: [SLOT], complete: true };
    },
  };
  const booking = { eventsSource: 'google:primary', listEvents: list };
  const { parts } = await read({ studio: { calendar: reader, booking }, sales: { calendar: reader } });
  expect(parts).toHaveLength(1);
  expect(asked).toBe(1);
});

it.each([
  ['fails', { list: () => Promise.reject(new Error('gone')) }],
  ['answers in part', { list: async () => ({ events: [event], complete: false }) }],
  ['cannot be opened', 'broken'],
])('one that %s is named and does not hide the other', async (_how, calendar) => {
  const { parts } = await read({ studio: { calendar }, sales: { booking: { listEvents: list } } });
  const studio = parts.find(({ name }) => name === 'the calendar of studio (calendar.fake)');
  expect(studio).toBeDefined();
  expect(studio?.busy).toBeUndefined();
  expect(parts.find(({ name }) => name === 'the calendar of sales (booking.fake)')?.busy).toEqual([SLOT]);
});

it('none is connected', async () => {
  expect((await read({})).parts).toEqual([]);
});

it('the running service lets the check ask its calendars, and no longer once it is closed', async () => {
  const h = await settingsHome();
  const local = { host: '127.0.0.1', port: 0 };
  const service = await startService({
    home: h.home,
    mechanism: createAdapterMechanism({ env: {}, adapters: ADAPTERS, stored: storedSettings }),
    logger: createLogger({ level: 'silent' }),
    config: { operator: local, public: local },
  });
  onTestFinished(() => service.close());
  expect(await readDiary(h.home, WINDOW)).toMatchObject({ connected: 0, failed: [] });
  await service.close();
  expect(await readDiary(h.home, WINDOW)).toBeUndefined();
});
