// PANT-2802: `meet-page.ts` against Meet page fixtures in a real DOM. The locators, the in-page caption
// snapshot and `enter()` are the repo's own; only the page is a file. A fixture under `recorded/` came
// from a real Meet page through scripts/meet-capture/capture.js; one under `synthetic/` is a hand-written
// stand-in that agrees with the selectors by construction and proves the harness, not Meet. Each test
// name carries which of the two it ran on.
//
// READINGS is what the joiner sees today in each state. Where that is not what the receptionist needs,
// the gap is a failing expectation (`it.fails`) naming the ticket that closes it.
import { readFileSync } from 'node:fs';
import type { Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  captionReader,
  meetControls,
  meetPage,
  snapshot,
} from '../../../src/adapters/channel/meet-browser/meet-page.js';
import {
  acquireFixtureBrowser,
  type FixtureContext,
  type FixtureScript,
  fixtureContext,
  MEET_LINK,
  meetFixture,
  releaseFixtureBrowser,
} from '../../support/meet-pages.js';

interface Reading {
  join?: string;
  guest: boolean;
  denied: boolean;
  signIn: boolean;
  muted: boolean;
  captions: 'on' | 'off' | 'none';
  inCall: boolean;
  count?: number;
  speakers?: string[];
}

const BEFORE: Reading = { guest: false, denied: false, signIn: false, muted: false, captions: 'none', inCall: false };
const IN_CALL: Reading = { ...BEFORE, captions: 'on', inCall: true };

const READINGS: Record<string, Reading> = {
  'join-now': { ...BEFORE, join: 'Join now' },
  'join-now-without-camera': BEFORE,
  'ask-to-join': { ...BEFORE, join: 'Ask to join' },
  'request-denied': { ...BEFORE, denied: true },
  'continue-without-mic-and-camera': { ...BEFORE, join: 'Join now', muted: true },
  'mic-permission-needed': { ...BEFORE, join: 'Join now' },
  'microphone-problem': { ...IN_CALL, count: 2, speakers: ['You'] },
  'captions-two-speakers': { ...IN_CALL, count: 3, speakers: ['You', 'Example Person', 'Example Guest'] },
  'captions-menu': { ...IN_CALL, captions: 'none', count: 2, speakers: [] },
  'participants-before': { ...IN_CALL, count: 2, speakers: ['Example Person'] },
  'participant-joined': { ...IN_CALL, count: 3, speakers: ['Example Person'] },
  'participant-swapped': { ...IN_CALL, count: 2, speakers: [] },
  'guests-waiting': { ...IN_CALL, count: 2, speakers: ['Example Person'] },
  'chat-panel': { ...IN_CALL, count: 3, speakers: ['You', 'Example Person'] },
  'breakout-prompt': { ...IN_CALL, count: 3, speakers: ['Example Person'] },
  removed: BEFORE,
  'call-ended': BEFORE,
};

const STATES = (
  JSON.parse(readFileSync(new URL('../../../../../scripts/meet-capture/states.json', import.meta.url), 'utf8')) as {
    states: { id: string; title: string; fixtures: string[] }[];
  }
).states;
const FIXTURES = STATES.flatMap((state) =>
  state.fixtures.map((id) => ({ id, state: state.title, from: meetFixture(id).provenance })),
);

let browser: Browser;
const open: FixtureContext[] = [];

beforeAll(async () => {
  browser = await acquireFixtureBrowser();
});
afterEach(async () => {
  for (const one of open.splice(0)) await one.context.close();
});
afterAll(() => releaseFixtureBrowser());

async function pageOn(script: FixtureScript) {
  const fixture = await fixtureContext(browser, script);
  open.push(fixture);
  return { fixture, page: await fixture.context.newPage() };
}

async function readingOf(id: string): Promise<Reading> {
  const { page } = await pageOn({ start: id });
  await page.goto(MEET_LINK, { waitUntil: 'domcontentloaded' });
  const c = meetControls(page);
  const inCall = await c.hangup.isVisible();
  const sample = inCall ? await page.evaluate(snapshot) : undefined;
  return {
    ...((await c.join.isVisible()) ? { join: (await c.join.innerText()).trim() } : {}),
    guest: await c.guest.isVisible(),
    denied: await c.denied.isVisible(),
    signIn: await c.signIn.isVisible(),
    muted: await c.muted.isVisible(),
    captions: (await c.captionsOn.isVisible()) ? 'on' : (await c.captions.isVisible()) ? 'off' : 'none',
    inCall,
    ...(sample ? { count: sample.count, speakers: sample.captions.map((row) => row.speaker) } : {}),
  };
}

describe('Meet page fixtures', () => {
  it('cover the fourteen states of PANT-2802, and say how many are recorded', () => {
    expect(STATES).toHaveLength(14);
    expect(Object.keys(READINGS).sort()).toEqual(FIXTURES.map(({ id }) => id).sort());
    const recorded = STATES.filter((state) => state.fixtures.every((id) => meetFixture(id).provenance === 'recorded'));
    console.info(`meet fixtures: ${recorded.length}/${STATES.length} states recorded from a real Meet page`);
    // Set once every state is recorded, so a stand-in can never come back unnoticed.
    if (process.env.CARDEA_MEET_REQUIRE_RECORDED === '1') expect(recorded).toHaveLength(STATES.length);
  });

  it.each(FIXTURES)('$state: what the joiner sees on $id [$from]', async ({ id }) => {
    expect(await readingOf(id)).toEqual(READINGS[id]);
  });

  it('never lets the fixture browser reach the network', async () => {
    const { fixture, page } = await pageOn({ start: 'join-now' });
    await page.goto(MEET_LINK, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => fetch('https://meet.google.com/other').catch(() => undefined));
    expect(fixture.navigations()).toBe(1);
    expect(fixture.refused()).toBeGreaterThanOrEqual(1);
  });
});

describe('meetPage.enter on Meet page fixtures', () => {
  const enter = async (script: FixtureScript) => {
    const { fixture, page } = await pageOn(script);
    const controls = meetPage(page);
    let waited = 0;
    const refusal = await controls.enter(MEET_LINK, 'Example Desk (AI assistant)', () => {
      waited += 1;
    });
    return { fixture, page, controls, waited, refusal };
  };

  it(`Join now enters the call and leaves captions on [${meetFixture('join-now').provenance}]`, async () => {
    const run = await enter({ start: 'join-now', onClick: [{ label: '^join now$', show: 'captions-two-speakers' }] });
    expect(run.refusal).toBeUndefined();
    expect(run.waited).toBe(0);
    expect(await run.fixture.clicks()).toEqual(['Join now']);
    const sample = await run.controls.read();
    expect(sample?.count).toBe(3);
    // Two polls 600 ms apart: the reader hands on the other two speakers and never the receptionist's own line.
    const read = captionReader();
    read(sample?.captions ?? [], 0);
    expect(read((await run.controls.read())?.captions ?? [], 600)).toEqual([
      { speaker: 'Example Person', text: 'Shall we look at the plan?' },
      { speaker: 'Example Guest', text: 'Yes, I have ten minutes.' },
    ]);
    await run.controls.leave();
    expect(await run.fixture.clicks()).toEqual(['Join now', 'Leave call']);
  });

  it(`Ask to join reports waiting, then is let in and turns captions on [${meetFixture('ask-to-join').provenance}]`, async () => {
    const { fixture, page } = await pageOn({ start: 'ask-to-join' });
    const controls = meetPage(page);
    let waited = 0;
    const entering = controls.enter(MEET_LINK, 'Example Desk (AI assistant)', () => {
      waited += 1;
    });
    await expect.poll(() => waited, { timeout: 10_000 }).toBe(1);
    await fixture.show('captions-menu');
    await fixture.show('participants-before');
    expect(await entering).toBeUndefined();
    expect(await fixture.clicks()).toEqual(['Ask to join']);
    expect((await controls.read())?.count).toBe(2);
  });

  it(`a denied knock is not_admitted [${meetFixture('request-denied').provenance}]`, async () => {
    const run = await enter({ start: 'ask-to-join', onClick: [{ label: '^ask to join$', show: 'request-denied' }] });
    expect(run.refusal).toBe('not_admitted');
    expect(run.waited).toBe(1);
  });

  it(`chat messages are never read as captions [${meetFixture('chat-panel').provenance}]`, async () => {
    const run = await enter({ start: 'join-now', onClick: [{ label: '^join now$', show: 'chat-panel' }] });
    const sample = await run.controls.read();
    expect(JSON.stringify(sample)).not.toContain('agenda');
    expect(sample?.captions.map((row) => row.speaker)).toEqual(['You', 'Example Person']);
  });

  it.each(['removed', 'call-ended'])(`%s reads as no call`, async (id) => {
    const run = await enter({ start: 'join-now', onClick: [{ label: '^join now$', show: 'participants-before' }] });
    expect(await run.controls.read()).toBeDefined();
    await run.fixture.show(id);
    expect(await run.controls.read()).toBeUndefined();
  });
});

// What the pages show that the joiner does not act on yet. Each fails today; the named ticket makes it
// pass and turns `it.fails` into `it`.
describe('known gaps on Meet page fixtures', () => {
  it.fails('PANT-2805: "Join now without camera" is a join button', async () => {
    expect((await readingOf('join-now-without-camera')).join).toBe('Join now without camera');
  });

  it.fails('PANT-2805: captions can be turned on from the Captions and translation menu', async () => {
    const { page } = await pageOn({ start: 'captions-menu' });
    await page.goto(MEET_LINK, { waitUntil: 'domcontentloaded' });
    const c = meetControls(page);
    expect((await c.captions.isVisible()) || (await c.captionsOn.isVisible())).toBe(true);
  });

  it.fails('PANT-2805: removed and call ended read differently', async () => {
    expect(await readingOf('removed')).not.toEqual(await readingOf('call-ended'));
  });

  it.fails('PANT-2806: a swap of one participant for another is seen with the count unchanged', async () => {
    const before = await readingOf('participants-before');
    const after = await readingOf('participant-swapped');
    expect({ count: after.count, speakers: [] }).not.toEqual({ count: before.count, speakers: [] });
  });
});
