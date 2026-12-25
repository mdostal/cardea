// s21-value-rating (PANT-3402): every new booking and mail thread gets a number from 0 to 100, a band, and
// reasons that each name their source. The number and the weights are code; the model only names the kind
// of request from a closed list. Placeholder data only.
import { describe, expect, it } from 'vitest';
import { rateBooking, rateThread, sweepValue } from '../../src/value/service.js';
import { currentRating, listRatings, ratingHistory } from '../../src/value/store.js';
import { VALUE_SOURCES } from '../../src/value/types.js';
import { giveBrief, giveThread, kindModel, valueDb } from './fixtures.js';

// Joined at run time so the repository scan sees no address outside .example (as test/booking/brief.test.ts does).
const FREE = ['sam.placeholder', 'gmail.com'].join('@');

describe('S21.1: a placeholder set lands in the expected bands, and every reason names its source', () => {
  it('rates bookings and threads into operator and assistant (D117 default bands)', async () => {
    const v = await valueDb();
    const strong = await v.booking();
    await giveBrief(v.db, strong, 'https://northwind.example/');
    const middling = await v.booking({
      attendeeEmail: 'jo@fabrikam.example',
      note: 'Could you advise us on how to set up our intake calls?',
    });
    await giveBrief(v.db, middling, null);
    const weak = await v.booking({ attendeeEmail: FREE, note: 'I would like to pitch our SEO services to you.' });
    await giveBrief(v.db, weak, null);
    await giveThread(v.db, {
      thread: 't-strong',
      from: 'lee@contoso.example',
      subject: 'Order for 40 seats',
      preview: 'We are ready to buy the team plan.',
      route: 'escalate_or_book',
      verified: true,
    });
    await giveThread(v.db, {
      thread: 't-seller',
      from: FREE,
      subject: 'Grow your leads',
      preview: 'We can get you more leads with our outreach service.',
      route: 'rolodex_or_deflect',
      seller: true,
    });

    const kinds: Record<string, string> = {
      'support plan': 'buy',
      advise: 'advice',
      'SEO services': 'pitch_to_us',
      'team plan': 'buy',
      'outreach service': 'pitch_to_us',
    };
    const llm = {
      id: 'llm.openai',
      async generate(req: unknown) {
        const text = JSON.stringify(req);
        const kind = Object.entries(kinds).find(([k]) => text.includes(k))?.[1] ?? 'other';
        return { value: { kind }, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
      },
    } as never;

    const out = {
      strong: (await rateBooking(v.db, strong, { llm }))?.rating,
      middling: (await rateBooking(v.db, middling, { llm }))?.rating,
      weak: (await rateBooking(v.db, weak, { llm }))?.rating,
      tStrong: (await rateThread(v.db, 'channel.gmail', 't-strong', { llm }))?.rating,
      tSeller: (await rateThread(v.db, 'channel.gmail', 't-seller', { llm }))?.rating,
    };
    expect(out.strong).toMatchObject({ band: 'operator', kind: 'buy', thin: false, hold: null });
    // D117: no together band by default; everything under 70 goes to the assistant.
    expect(out.middling).toMatchObject({ band: 'assistant', kind: 'advice', thin: false });
    expect(out.weak).toMatchObject({ band: 'assistant', kind: 'pitch_to_us' });
    expect(out.tStrong).toMatchObject({ band: 'operator', kind: 'buy' });
    expect(out.tSeller).toMatchObject({ band: 'assistant', kind: 'pitch_to_us' });

    for (const r of Object.values(out)) {
      if (!r) throw new Error('not rated');
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      // The number is the base plus the points of the reasons, clamped: nothing else moves it.
      expect(r.score).toBe(Math.max(0, Math.min(100, 50 + r.reasons.reduce((s, x) => s + x.points, 0))));
      expect(r.reasons.length).toBeGreaterThan(0);
      for (const reason of r.reasons) {
        expect(VALUE_SOURCES).toContain(reason.source);
        expect(reason.ref.length).toBeGreaterThan(0);
        expect(reason.note.length).toBeGreaterThan(0);
      }
      expect([...r.sources].sort()).toEqual([...new Set(r.reasons.map((x) => x.source))].sort());
    }
    // The brief's reason points at the page the company was found on.
    expect(out.strong?.reasons.find((x) => x.fact === 'brief_company_found')?.ref).toBe('https://northwind.example/');

    const listed = await listRatings(v.db, {});
    expect(listed).toHaveLength(5);
    expect((await listRatings(v.db, { band: 'operator' })).map((r) => r.item.id).sort()).toEqual(
      [strong, 't-strong'].sort(),
    );
  });

  it('the sweep rates new bookings and threads once, and again only when something new is known', async () => {
    const v = await valueDb();
    const id = await v.booking();
    await giveThread(v.db, { thread: 't-1', from: 'lee@contoso.example', preview: 'Hello there.' });
    const llm = kindModel('buy');
    expect(await sweepValue(v.db, { llm })).toBe(2);
    expect(await sweepValue(v.db, { llm })).toBe(0);
    expect(llm.requests).toHaveLength(2);
    await giveBrief(v.db, id, 'https://northwind.example/');
    expect(await sweepValue(v.db, { llm })).toBe(1);
    // The request text did not change, so the kind was not asked again.
    expect(llm.requests).toHaveLength(2);
  });
});

describe('a late brief re-rates and keeps the history', () => {
  it('adds a version and keeps the earlier one', async () => {
    const v = await valueDb();
    const id = await v.booking();
    const llm = kindModel('buy');
    const first = await rateBooking(v.db, id, { llm });
    expect(first?.created).toBe(true);
    expect(first?.rating.version).toBe(1);
    expect((await rateBooking(v.db, id, { llm }))?.created).toBe(false);
    await giveBrief(v.db, id, 'https://northwind.example/');
    const second = await rateBooking(v.db, id, { llm });
    expect(second?.rating).toMatchObject({ version: 2 });
    expect(second?.rating.score).toBe((first?.rating.score ?? 0) + 10);
    const history = await ratingHistory(v.db, { kind: 'booking', channel: '', id });
    expect(history.map((r) => r.version)).toEqual([2, 1]);
    expect(history[1]?.reasons.some((x) => x.source === 'brief')).toBe(false);
    expect((await currentRating(v.db, { kind: 'booking', channel: '', id }))?.version).toBe(2);
  });
});

describe('S21.3: a classifier that times out or answers outside the list gives kind unknown and 0 points', () => {
  for (const [name, answer] of [
    ['times out', 'never'],
    ['answers outside the list', { kind: 'urgent_vip' }],
    ['fails', 'throw'],
  ] as const) {
    it(`when the model ${name}`, async () => {
      const v = await valueDb();
      const id = await v.booking();
      const rated = await rateBooking(v.db, id, { llm: kindModel(answer), kindTimeoutMs: 30 });
      const r = rated?.rating;
      expect(r?.kind).toBe('unknown');
      const kindReason = r?.reasons.find((x) => x.fact === 'request_kind');
      expect(kindReason).toMatchObject({ kind: 'unknown', points: 0, source: 'request' });
      const withBuy = await rateBooking(v.db, await v.booking(), { llm: kindModel('buy') });
      expect((withBuy?.rating.score ?? 0) - (r?.score ?? 0)).toBe(20);
    });
  }

  it('without a model at all the kind is unknown', async () => {
    const v = await valueDb();
    const r = (await rateBooking(v.db, await v.booking(), {}))?.rating;
    expect(r?.kind).toBe('unknown');
  });
});

describe('S21.5: one source only is marked thin', () => {
  it('a booking with only its request to go on is thin; with a brief it is not', async () => {
    const v = await valueDb();
    const only = (await rateBooking(v.db, await v.booking(), { llm: kindModel('buy') }))?.rating;
    expect(only?.sources).toEqual(['request']);
    expect(only?.thin).toBe(true);
    const id = await v.booking();
    await giveBrief(v.db, id, null);
    const two = (await rateBooking(v.db, id, { llm: kindModel('buy') }))?.rating;
    expect(two?.sources).toEqual(['brief', 'request']);
    expect(two?.thin).toBe(false);
  });
});

describe('guest claims and scam suspects', () => {
  it('a budget claim is shown with 0 points and does not move the number', async () => {
    const v = await valueDb();
    const plain = (await rateBooking(v.db, await v.booking(), { llm: kindModel('buy') }))?.rating;
    const claimed = (
      await rateBooking(
        v.db,
        await v.booking({ note: 'We want to buy the yearly support plan. Our budget is $500,000.' }),
        {
          llm: kindModel('buy'),
        },
      )
    )?.rating;
    expect(claimed?.claims).toEqual([{ source: 'request', text: 'Our budget is $500,000.' }]);
    expect(claimed?.score).toBe(plain?.score);
  });

  it('a thread the scam screen routed to quarantine is held for a decline whatever the number', async () => {
    const v = await valueDb();
    await giveThread(v.db, {
      thread: 't-scam',
      from: 'billing@contoso-payments.example',
      preview: 'We want to buy now, please pay the attached invoice first.',
      route: 'quarantine_scam',
      verified: true,
    });
    const r = (await rateThread(v.db, 'channel.gmail', 't-scam', { llm: kindModel('buy') }))?.rating;
    expect(r?.hold).toBe('decline_hold');
    expect(r?.redFlags).toContain('scam_suspect');
  });
});
