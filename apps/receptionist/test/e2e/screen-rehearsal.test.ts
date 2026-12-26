// s24-rehearsal, S24.60 (plan 9.3, 9.4): a scripted meeting with the seat sitting in, the fake model and the fake
// fetcher, on a running service, driven in headless Chromium at 1920x1080 and at 390x844 at once. Both screens show
// the overview from the start, a point within its target, an agreed and an open item with their lines, the brief, a
// lookup and an answer; a note typed on one screen shows on the other; and a guest's "stop recording" stops every
// step. The speed of each target of plan 9.3 is measured on the real clock and the spend of plan 9.4 over a
// simulated hour of talk; both tables are written to the run's output.
//
// Stand-ins only. The seat is scripted: the meeting's state, its roster and its lines go onto the service's own
// event bus as the Meet seat would put them there, and the screen's steps are built as a live meeting builds them, on
// the service's own screen room. Models are fakes that report the token counts of plan 9.4; the lookup reads a fake
// homepage through the service's test seam (`lookupGet`). No network, no Google page, no visible window. Invented
// names, example domains and an invented link only. Skipped, with the reason, where no Chromium or no built operator
// UI is found (`npm run build` builds it; `CARDEA_UI_E2E_CHROMIUM` names a browser).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PublicClaim } from '../../src/booking/brief.js';
import { openBookingStore } from '../../src/booking/store.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import { createEventBus } from '../../src/events/bus.js';
import { type ScreenEvent, untrustedText } from '../../src/events/types.js';
import type { PublicAnswer } from '../../src/net/public-get.js';
import { type AskAnswer, roomAskStep } from '../../src/screen/ask.js';
import { type PointsAnswer, roomPointsStep } from '../../src/screen/points.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { fakeTimers } from '../companion/rig.js';
import { type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { answer } from '../screen/points-rig.js';
import { slug } from '../store/fixtures.js';
import { pairingCode } from '../support/browser-session.js';
import { SLUG } from '../support/fake-providers.js';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '../../../operator-ui/dist/index.html');
const TITLE = 'Example planning';
const GUEST = 'Riley Sample';
const SITE = 'northwind.example';
const DESCRIPTION = 'Northwind Example makes garden furniture for small balconies';
const CLAIM: PublicClaim = {
  claim: 'Example Retail sells outdoor furniture online',
  source: 'https://retail.example/about',
};
const POINT = 'Riley is worried the timeline is tight';
const AGREED = 'The pilot starts with the design team in March';
const OPEN = 'Pricing for the second year';
const ANSWER = 'Pricing for the second year is still open; Riley will come back to it';
const OWN_NOTE = 'Send Riley the pilot plan after the call';
const S18_NOTE = 'Ask who signs off the second year';

/** The scripted call: line numbers are what the points step's model is shown, from 1. */
const LINES = [
  ['Host', 'Thanks for joining, let us go through the rollout plan.'],
  [GUEST, 'We agreed the pilot starts with the design team in March.'],
  [GUEST, 'Pricing for the second year is still open, we will come back to it.'],
  ['Host', 'Who is your current supplier?'],
  [GUEST, `Their site is ${SITE} if you want to look.`],
  [GUEST, 'I am a little worried the timeline is tight.'],
] as const;

/** Plan 9.3: Cardea's own part of each target, in milliseconds. */
const TARGETS = {
  overview: 2_000,
  point: 20_000,
  item: 60_000,
  thinking: 1_000,
  answer: 8_000,
  looking: 1_000,
  lookup: 15_000,
  s18: 30_000,
  own: 1_000,
} as const;

/** Plan 9.4: the tokens of one run of each step. */
const PLAN_TOKENS = {
  points: { inputTokens: 2_000, outputTokens: 150 },
  items: { inputTokens: 3_500, outputTokens: 250 },
  ask: { inputTokens: 8_000, outputTokens: 300 },
} as const;
/** Plan 9.4: runs in an hour and cents per run. */
const PLAN_HOUR = { points: [60, 0.26], items: [15, 0.45], ask: [10, 0.92] } as const;
const PLAN_TOTAL = 32;
const LIMIT = 40;

/** A fake model: `reply` answers call `n` (from 1), and every call reports `usage(n)`. */
function planModel<A>(reply: (call: number) => A, usage: (call: number) => LlmResponse<unknown>['usage']) {
  const calls: LlmRequest<unknown>[] = [];
  const model: LlmAdapter & { calls: LlmRequest<unknown>[] } = {
    id: 'fake-plan',
    calls,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      calls.push(req as LlmRequest<unknown>);
      const call = calls.length;
      return { value: reply(call) as unknown as T, usage: usage(call), finishReason: 'stop', model: 'fake' };
    },
  };
  return model;
}

/** Every fourth points run, the first included, also updates the agreed and open list (POINTS_AGENDA_EVERY). */
const itemsRun = (call: number) => call % 4 === 1;

const homepage = (description: string): PublicAnswer => ({
  status: 200,
  contentType: 'text/html; charset=utf-8',
  location: undefined,
  body: Buffer.from(`<html><head><meta name="description" content="${description}"></head></html>`),
});

const realTimers = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How long `wait` took to resolve, counted from `since`. */
async function until(since: number, wait: Promise<unknown>): Promise<number> {
  await wait;
  return Date.now() - since;
}

const visible = (page: Page, selector: string, hasText?: string, timeout = 30_000) =>
  page
    .locator(selector, hasText === undefined ? {} : { hasText })
    .first()
    .waitFor({ state: 'visible', timeout });

const findBrowser = async (): Promise<Browser | string> => {
  if (!existsSync(DIST)) return 'no built operator UI (run `npm run build`)';
  try {
    return await chromium.launch({
      executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
      args: ['--disable-gpu'],
    });
  } catch (error) {
    return `no Chromium (${(error as Error).message.split('\n')[0]})`;
  }
};

function table(title: string, head: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = head.map((cell, i) => Math.max(cell.length, ...rows.map((row) => (row[i] ?? '').length)));
  const line = (row: readonly string[]) => `| ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  return [title, line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

let browser: Browser | undefined;
let skipped = '';
let h: MeetingsHome | undefined;

beforeAll(async () => {
  const found = await findBrowser();
  if (typeof found === 'string') skipped = found;
  else browser = found;
});
afterAll(async () => {
  await browser?.close();
});
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('s24-rehearsal: the call screen in a scripted meeting (S24.60)', () => {
  it('shows every part on a desktop and a phone screen within plan 9.3, and stops at a guest’s stop', async (ctx) => {
    if (browser === undefined) {
      ctx.skip(`screen rehearsal skipped: ${skipped}`);
      return;
    }
    const fetched: string[] = [];
    h = await meetingsHome({
      lookupGet: async (url: URL) => {
        fetched.push(url.href);
        return homepage(DESCRIPTION);
      },
    });
    const id = await h.hold({ title: TITLE });
    const [held, target] = await h.withStore(async (meetings) => Promise.all([meetings.get(id), meetings.target(id)]));
    const startsAt = held?.startsAt ?? '';
    // The booking this receptionist made for the meeting, with its brief (s24-research).
    await withReceptionistFile(h.home, slug(SLUG), async (db) => {
      const b = await (await openBookingStore(db)).create({
        eventTypeId: '101',
        state: 'booked',
        attendeeName: GUEST,
        attendeeTimeZone: 'UTC',
        slotStart: startsAt,
      });
      await db.run(
        `UPDATE booking_requests SET meeting_url=?,brief_slot=slot_start,brief_public=?,brief_private=?,brief_checked=?
          WHERE id=?`,
        [target?.link, JSON.stringify([CLAIM]), JSON.stringify(['private']), Date.now(), b.id],
      );
    });
    await h.start();
    const service = h.started.at(-1);
    if (service === undefined) throw new Error('the service did not start');
    const { bus } = service.events;
    const room = service.screen;
    const screen: ScreenEvent[] = [];
    bus.subscribeScreen({ scopeId: SLUG }, (e) => {
      if (e.meetingId === id) screen.push(e);
    });
    const origin = new URL(service.operatorUrl).origin;

    const open = async (width: number, height: number): Promise<Page> => {
      const context = await (browser as Browser).newContext({ viewport: { width, height } });
      const page = await context.newPage();
      await page.goto(`${origin}/ui/`);
      await page.getByLabel('Pairing code').fill(await pairingCode(h?.home ?? ''));
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByLabel('Pairing code').waitFor({ state: 'detached', timeout: 20_000 });
      // Meeting states are live only, never replayed: the screen's stream is open before the seat says anything.
      const streaming = page.waitForResponse((r) => r.url().includes('/api/v1/events/stream') && r.status() === 200);
      await page.goto(`${origin}/ui/screen/${id}?receptionist=${SLUG}`);
      await streaming;
      await visible(page, 'header.screen-band', 'Private: do not share');
      return page;
    };
    const desktop = await open(1920, 1080);
    const phone = await open(390, 844);
    const both = [desktop, phone];
    const timings: Record<keyof typeof TARGETS, number> = {
      overview: 0,
      point: 0,
      item: 0,
      thinking: 0,
      answer: 0,
      looking: 0,
      lookup: 0,
      s18: 0,
      own: 0,
    };

    // From the start, before the seat sits in: the band, the purpose, the time and the brief.
    expect(await desktop.locator('main.call-screen').getAttribute('data-layout')).toBe('three-columns');
    expect(await phone.locator('main.call-screen').getAttribute('data-layout')).toBe('tabs');
    expect(await phone.locator('[role="tab"][aria-selected="true"]').getAttribute('data-tab')).toBe('overview');
    for (const page of both) {
      await visible(page, 'header.screen-band', TITLE);
      expect(await page.getByRole('timer', { name: 'Time' }).textContent()).not.toBe('…');
    }
    await visible(desktop, 'ul[aria-label="Brief"] li[data-claim]', CLAIM.claim);

    // The seat sits in and sees who is on: the overview, on both screens.
    const sat = Date.now();
    bus.publishMeeting({ scopeId: SLUG, meetingId: id, type: 'meeting.state', data: { state: 'sitting_in' } });
    bus.publishPeople({
      scopeId: SLUG,
      meetingId: id,
      type: 'meeting.people',
      audience: 'operator_only',
      data: { people: 2, recorders: 0, complete: true },
      untrusted: { 'names[0]': untrustedText(GUEST, 'party') },
    });
    timings.overview = await until(
      sat,
      Promise.all(
        both.flatMap((page) => [
          visible(page, '[data-assistant]', 'AI, listening'),
          visible(page, 'ul[aria-label="People"]', GUEST),
        ]),
      ),
    );

    // The steps, built as a live meeting builds them, on the service's own room and bus.
    const pointsLlm = planModel<PointsAnswer>(
      (call) =>
        call === 1
          ? answer({
              points: [{ text: POINT, lines: [6] }],
              items: [
                { kind: 'agreed', text: AGREED, lines: [2] },
                { kind: 'open', text: OPEN, lines: [3] },
              ],
              candidates: [{ text: SITE, lines: [5] }],
            })
          : answer({}),
      (call) => (itemsRun(call) ? PLAN_TOKENS.items : PLAN_TOKENS.points),
    );
    const points = roomPointsStep(room, bus, {
      slug: SLUG,
      meetingId: id,
      llm: pointsLlm,
      timers: realTimers,
      limitCents: LIMIT,
    });
    const askLlm = planModel<AskAnswer>(
      () => ({ text: ANSWER, lines: [3], entries: [] }),
      () => PLAN_TOKENS.ask,
    );
    const ask = roomAskStep(room, bus, { slug: SLUG, meetingId: id, llm: askLlm, limitCents: LIMIT });
    let itemLine = 0;
    for (const [index, [, text]] of LINES.entries()) {
      if (index === 1) itemLine = Date.now();
      points.hear({ text });
      ask.hear({ text });
    }
    const paused = Date.now() + 1_500;
    await Promise.all([
      (async () => {
        timings.point = await until(paused, visible(desktop, 'ul[aria-label="Quick points"] li[data-point]', POINT));
      })(),
      (async () => {
        timings.item = await until(
          itemLine,
          Promise.all([
            visible(desktop, 'ul[aria-label="Agreed"] li[data-item]', AGREED),
            visible(desktop, 'ul[aria-label="Still open"] li[data-item]', OPEN),
          ]),
        );
      })(),
    ]);
    await points.settle();
    // Each item and the point name their lines; the phone shows them in its own tabs.
    await visible(desktop, 'ul[aria-label="Agreed"] li[data-item]', 'line 2');
    await visible(desktop, 'ul[aria-label="Still open"] li[data-item]', 'line 3');
    await visible(desktop, 'ul[aria-label="Quick points"] li[data-point]', 'line 6');
    await visible(phone, 'ul[aria-label="Agreed"] li[data-item]', AGREED);
    await phone.locator('[role="tab"][data-tab="notes"]').click();
    await visible(phone, 'ul[aria-label="Quick points"] li[data-point]', POINT);
    await visible(desktop, '[data-spend]', `of ${LIMIT}¢ so far`);

    // An s18 note reaches the screen.
    const noted = Date.now();
    bus.publishCompanion({
      scopeId: SLUG,
      meetingId: id,
      type: 'companion.note',
      audience: 'operator_only',
      data: { noteId: 'note-1', kind: 'question', sources: [{ kind: 'transcript', ref: '3' }] },
      untrusted: { note: untrustedText(S18_NOTE, 'companion_note') },
    });
    timings.s18 = await until(noted, visible(desktop, 'section[data-panel="cardea"] li[data-note]', S18_NOTE));

    // Ask Cardea: "Thinking…" at once, then the answer with the line it came from.
    await desktop.locator('#ask-cardea-question').fill('What is still open?');
    const asked = Date.now();
    await desktop.getByRole('button', { name: 'Ask', exact: true }).click();
    timings.thinking = await until(asked, visible(desktop, 'ul[aria-label="Questions to Cardea"] li[data-ask]'));
    timings.answer = await until(
      asked,
      visible(desktop, 'ul[aria-label="Questions to Cardea"] li[data-ask][data-state="answered"]', ANSWER),
    );
    await visible(desktop, 'li[data-ask][data-state="answered"]', 'line 3');
    await ask.settle();

    // The site heard, looked up from the Research panel: "Looking up…" at once, then what its homepage says.
    const candidate = desktop.locator('ul[aria-label="Names and sites heard"] li', { hasText: SITE });
    const looked = Date.now();
    await candidate.getByRole('button', { name: 'Look up' }).click();
    timings.looking = await until(looked, visible(desktop, 'ul[aria-label="Looked up"] li[data-lookup]'));
    timings.lookup = await until(
      looked,
      visible(desktop, 'ul[aria-label="Looked up"] li[data-lookup][data-state="found"]', DESCRIPTION),
    );
    expect(fetched).toEqual([`https://${SITE}/`]);

    // A note typed on the phone shows on the desktop screen.
    await phone.getByLabel('Add a note').fill(OWN_NOTE);
    const typed = Date.now();
    await phone.getByLabel('Add a note').press('Enter');
    timings.own = await until(
      typed,
      Promise.all([
        visible(desktop, 'ul[aria-label="Your notes"]', OWN_NOTE),
        visible(phone, 'ul[aria-label="Your notes"]', OWN_NOTE),
      ]),
    );

    // A guest says "stop recording": every step stops, and both screens say so.
    bus.publishMeeting({
      scopeId: SLUG,
      meetingId: id,
      type: 'meeting.state',
      data: { state: 'listening_stopped', reason: 'stop_recording' },
    });
    for (const page of both) await visible(page, '[data-stopped]', 'It hears nothing more in this meeting');
    const stops = screen.filter((e) => e.type === 'screen.state' && e.data.state === 'stopped');
    expect(new Set(stops.map((e) => (e.type === 'screen.state' ? e.data.step : '')))).toEqual(
      new Set(['points', 'ask', 'lookup']),
    );
    // Nothing runs after the stop: a line heard now reaches no model.
    const before = pointsLlm.calls.length;
    points.hear({ text: 'One more thing about the budget.' });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await points.settle();
    expect(pointsLlm.calls.length).toBe(before);
    for (const page of both) await page.context().close();
    points.stop();
    ask.stop();

    process.stdout.write(
      `\n${table(
        'Plan 9.3, the screen rehearsal (real clock, both screens open)',
        ['What', 'Measured', 'Target', 'Within'],
        (Object.keys(TARGETS) as (keyof typeof TARGETS)[]).map((key) => [
          key,
          `${timings[key]} ms`,
          `${TARGETS[key]} ms`,
          timings[key] <= TARGETS[key] ? 'yes' : 'NO',
        ]),
      )}\n`,
    );
    for (const key of Object.keys(TARGETS) as (keyof typeof TARGETS)[]) {
      expect(timings[key], key).toBeLessThanOrEqual(TARGETS[key]);
    }
  }, 180_000);

  it('spends within plan 9.4 over a simulated hour of talk', async () => {
    const timers = fakeTimers();
    const bus = createEventBus({ clock: timers });
    const room = createScreenRoom(bus);
    room.watch(SLUG);
    const meetingId = 'mtg-hour';
    bus.publishMeeting({ scopeId: SLUG, meetingId, type: 'meeting.state', data: { state: 'sitting_in' } });
    const spend = room.spend(SLUG, meetingId, LIMIT);
    const cents = { points: [] as number[], items: [] as number[], ask: [] as number[] };
    let pointsCall = 0;
    const charged = (kind: keyof typeof cents, run: () => Promise<void>) => async () => {
      const was = spend.spentCents;
      await run();
      if (spend.spentCents > was) cents[kind].push(spend.spentCents - was);
    };
    const pointsLlm = planModel<PointsAnswer>(
      () => answer({}),
      (call) => {
        pointsCall = call;
        return itemsRun(call) ? PLAN_TOKENS.items : PLAN_TOKENS.points;
      },
    );
    const points = roomPointsStep(room, bus, { slug: SLUG, meetingId, llm: pointsLlm, timers, limitCents: LIMIT });
    const ask = roomAskStep(room, bus, {
      slug: SLUG,
      meetingId,
      llm: planModel<AskAnswer>(
        () => ({ text: 'Nothing is open.', lines: [], entries: [] }),
        () => PLAN_TOKENS.ask,
      ),
      limitCents: LIMIT,
    });
    // People talk without a break for an hour, a line a second; the operator asks every six minutes.
    for (let second = 1; second <= 3_600; second += 1) {
      const calls = pointsLlm.calls.length;
      const was = spend.spentCents;
      points.hear({ text: `Line ${second} of the meeting about the rollout.` });
      ask.hear({ text: `Line ${second} of the meeting about the rollout.` });
      timers.advance(1_000);
      await points.settle();
      if (pointsLlm.calls.length > calls && spend.spentCents > was) {
        cents[itemsRun(pointsCall) ? 'items' : 'points'].push(spend.spentCents - was);
      }
      if (second % 360 === 0) {
        await charged('ask', async () => {
          room.access(SLUG).ask(meetingId, `Question ${second / 360}: what is open?`);
          await ask.settle();
        })();
      }
    }
    const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
    const each = (values: readonly number[]) => (values.length === 0 ? 0 : sum(values) / values.length);
    const spent = spend.spentCents;
    const rows = (['points', 'items', 'ask'] as const).map((kind) => {
      const [runs, planned] = PLAN_HOUR[kind];
      return [
        kind,
        String(cents[kind].length),
        `${each(cents[kind]).toFixed(2)}¢`,
        `${sum(cents[kind]).toFixed(2)}¢`,
        `${runs} × ${planned}¢ = ${(runs * planned).toFixed(1)}¢`,
      ];
    });
    rows.push(['lookup', '-', '0¢ (no model)', '0¢', '0¢']);
    rows.push(['total', '', '', `${spent.toFixed(2)}¢ of ${LIMIT}¢`, `about ${PLAN_TOTAL}¢`]);
    process.stdout.write(
      `\n${table(
        'Plan 9.4, the screen spend over a simulated hour (items ride on every fourth points run)',
        ['Step', 'Runs', 'Cents a run', 'Spent', 'Plan'],
        rows,
      )}\n`,
    );

    // Each run costs what the plan says; the hour stays within the plan's total and under the limit.
    expect(each(cents.points)).toBeCloseTo(PLAN_HOUR.points[1], 5);
    expect(each(cents.items)).toBeCloseTo(PLAN_HOUR.items[1], 5);
    expect(each(cents.ask)).toBeCloseTo(PLAN_HOUR.ask[1], 5);
    expect(cents.points.length + cents.items.length).toBe(PLAN_HOUR.points[0]);
    expect(cents.items.length).toBe(PLAN_HOUR.items[0]);
    expect(cents.ask.length).toBe(PLAN_HOUR.ask[0]);
    expect(spent).toBeLessThanOrEqual(PLAN_TOTAL);
    expect(spend.stopped).toBe(false);
  });
});
