// PANT-4920: a dispatch asks the shared contact check before a first message. A person it calls `hold` or
// `taken` gets no draft; a "no" given to Cardea makes it answer `taken`; with the check down, first messages
// wait; follow-ups in an open conversation are not asked about. A fake checker stands in for GigRadar.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContactAnswer, ContactCheck, ContactHold, ContactWho } from '../../src/contracts/contact-check.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { readSettings } from '../../src/settings/service.js';
import type { Store } from '../../src/store/sqlite.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';
import { fakeComposer, SLUG, sampleList, storeConnections, withStore } from './support.js';

let h: FakeInstall;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const DAY = 86_400_000;
const QUINN = 'quinn@northbridge-partners.example';
const ARI = 'ari@hireventure.example';
const SAM = 'sam@lindenworks.example';

/** A fake shared check: each email's state, and every question and hold it was given. */
function fakeCheck(states: Record<string, ContactAnswer> = {}) {
  const asked: ContactWho[] = [];
  const holds: { who: ContactWho; hold: ContactHold }[] = [];
  const state = { down: false };
  const check: ContactCheck = {
    async check(who) {
      asked.push(who);
      if (state.down) throw new Error('down');
      return ('email' in who ? states[who.email] : undefined) ?? { state: 'free', until: null };
    },
    async hold(who, hold) {
      if (state.down) throw new Error('down');
      holds.push({ who, hold });
      if ('email' in who)
        states[who.email] = hold.what === 'no' ? { state: 'taken', until: null } : { state: 'hold', until: hold.until };
      return 'recorded';
    },
  };
  return { check, asked, holds, state };
}

async function chooseContactCheck(store: Store, id = 'contact_check.gigradar'): Promise<void> {
  const { document } = await readSettings(store);
  const next = { ...document, adapters: { ...document.adapters, contact_check: { id, settings: {} } } };
  await store.run('update settings set document = ? where singleton = 1', [JSON.stringify(next)]);
}

function rig(opener: (() => Promise<ContactCheck>) | undefined, chosen = 'contact_check.gigradar') {
  const mail = fakeComposer(h.home);
  const clock = { at: new Date('2026-12-18T10:00:00.000Z') };
  const services = {
    ...h.services,
    dispatch: {
      mail: mail.composer,
      now: () => clock.at,
      ...(opener === undefined ? {} : { contactCheck: async () => opener() }),
    },
  } as OperationServices;
  const ready = withStore(h.home, async (store) => {
    await storeConnections(store, [{ autonomy: 'approve_before_send' }]);
    await chooseContactCheck(store, chosen);
  });
  const run = async <T = any>(name: string, input: Record<string, unknown>): Promise<T> => {
    await ready;
    const ctx = createOperationContext({ home: h.home, via: 'cli', confirmedVia: 'prompt', services });
    return (await operations.invoke(ctx, name, input, { confirmed: true })) as T;
  };
  const show = async (id: string) =>
    (await run('dispatch.show', { slug: SLUG, id })) as { people: any[]; dispatch: any };
  const submit = async (list = sampleList()) =>
    (await run('dispatch.submit', { slug: SLUG, list })) as { dispatch: string; work: any };
  return { ...mail, clock, run, show, submit };
}

describe('PANT-4920: the shared contact check before a first message', () => {
  it('a person held or taken gets no first message; a free one does', async () => {
    const states: Record<string, ContactAnswer> = {
      [ARI]: { state: 'hold', until: '2027-01-05T09:00:00.000Z' },
      [SAM]: { state: 'taken', until: null },
    };
    const gig = fakeCheck(states);
    const r = rig(async () => gig.check);
    const { dispatch } = await r.submit();
    expect(r.composed.map((c) => c.to)).toEqual([QUINN]);
    // Only the key went out.
    expect(gig.asked).toEqual([{ email: QUINN }, { email: ARI }, { email: SAM }]);
    const { people } = await r.show(dispatch);
    expect(people.map((p) => [p.address, p.state, p.skip_reason])).toEqual([
      [QUINN, 'drafted', null],
      [ARI, 'queued', null],
      [SAM, 'skipped', 'contact_taken'],
    ]);
    expect(people[1].wait_reason).toMatch(/holds this person until 2027-01-05T09:00:00.000Z/);

    // Before the day, the held person is not even asked about again.
    gig.asked.length = 0;
    r.clock.at = new Date('2027-01-02T10:00:00.000Z');
    await r.run('dispatch.work', { slug: SLUG });
    expect(gig.asked).toEqual([]);
    expect(r.composed).toHaveLength(1);

    // After it, the check is asked again and a free answer lets the message be prepared.
    states[ARI] = { state: 'free', until: null };
    r.clock.at = new Date('2027-01-05T10:00:00.000Z');
    await r.run('dispatch.work', { slug: SLUG });
    expect(r.composed.map((c) => c.to)).toEqual([QUINN, ARI]);
  });

  it('with the check down, or unopenable, first messages wait and are asked about again later', async () => {
    const gig = fakeCheck();
    gig.state.down = true;
    const r = rig(async () => gig.check);
    const { dispatch, work } = await r.submit();
    expect(work).toMatchObject({ drafted: 0 });
    expect(r.composed).toEqual([]);
    const { people } = await r.show(dispatch);
    expect(people.map((p) => p.state)).toEqual(['queued', 'queued', 'queued']);
    expect(people[0].wait_reason).toMatch(/could not be reached/);

    gig.state.down = false;
    r.clock.at = new Date(r.clock.at.getTime() + DAY);
    await r.run('dispatch.work', { slug: SLUG });
    expect(r.composed).toHaveLength(3);
  });

  it('a chosen check that cannot be opened holds every first message', async () => {
    const r = rig(async () => {
      throw new Error('Contact check unavailable');
    });
    await r.submit();
    expect(r.composed).toEqual([]);
    const none = rig(undefined);
    await none.submit(sampleList({ list_ref: 'two' }));
    expect(none.composed).toEqual([]);
  });

  it('contact_check.none asks nobody', async () => {
    const gig = fakeCheck({ [SAM]: { state: 'taken', until: null } });
    const r = rig(async () => gig.check, 'contact_check.none');
    await r.submit();
    expect(gig.asked).toEqual([]);
    expect(r.composed).toHaveLength(3);
  });

  it('a "no" given to Cardea is kept by the check, which then answers taken', async () => {
    const gig = fakeCheck();
    const r = rig(async () => gig.check);
    const { dispatch } = await r.submit(sampleList({ people: [{ ref: 'p1', name: 'Quinn Harper', address: QUINN }] }));
    const { people } = await r.show(dispatch);
    const result = await r.run('outcomes.add', { slug: SLUG, person: people[0].id, kind: 'opted_out' });
    expect(result).toMatchObject({ state: 'closed', contact_check: 'recorded' });
    expect(gig.holds).toEqual([{ who: { email: QUINN }, hold: { what: 'no' } }]);
    expect(await gig.check.check({ email: QUINN })).toEqual({ state: 'taken', until: null });

    // A later list to the same person is stopped at the check.
    const again = await r.submit(
      sampleList({ list_ref: 'two', people: [{ ref: 'p1', name: 'Quinn Harper', address: QUINN }] }),
    );
    const shown = await r.show(again.dispatch);
    expect(shown.people[0].state).toBe('skipped');
  });

  it('a wait given to Cardea is kept with its day and moves the follow-up past it', async () => {
    const gig = fakeCheck();
    const r = rig(async () => gig.check);
    const { dispatch } = await r.submit(
      sampleList({
        people: [{ ref: 'p1', name: 'Quinn Harper', address: QUINN }],
        follow_up: { after_days: 2, wording: 'Hello {name}, just checking in on the proposal.', max: 1 },
      }),
    );
    const { people } = await r.show(dispatch);
    await expect(
      r.run('outcomes.add', { slug: SLUG, person: people[0].id, kind: 'booked', wait_until: '2027-02-01' }),
    ).rejects.toThrow();
    await expect(
      r.run('outcomes.add', {
        slug: SLUG,
        person: people[0].id,
        kind: 'handover_notes',
        notes: 'Asked to wait.',
        wait_until: '2026-12-01',
      }),
    ).rejects.toThrow();
    const result = await r.run('outcomes.add', {
      slug: SLUG,
      person: people[0].id,
      kind: 'handover_notes',
      notes: 'Asked to wait until February.',
      wait_until: '2027-02-01',
    });
    expect(result).toMatchObject({ contact_check: 'recorded' });
    expect(gig.holds).toEqual([{ who: { email: QUINN }, hold: { what: 'wait', until: '2027-02-01' } }]);
  });

  it('a follow-up in an open conversation is not asked about', async () => {
    const gig = fakeCheck();
    const r = rig(async () => gig.check);
    await r.submit(
      sampleList({
        people: [{ ref: 'p1', name: 'Quinn Harper', address: QUINN }],
        follow_up: { after_days: 2, wording: 'Hello {name}, just checking in on the proposal.', max: 1 },
      }),
    );
    const [first] = r.composed;
    if (first === undefined) throw new Error('Expected a draft');
    // A person approved it: what `replies.approve` leaves in the store once the mail left.
    await withStore(h.home, (store) =>
      store.run("UPDATE held_replies SET state='sent', sent_text=draft_text, sent_at=?, updated_at=? WHERE id=?", [
        r.clock.at.toISOString(),
        r.clock.at.toISOString(),
        first.replyId,
      ]),
    );
    await r.run('outcomes.list', { slug: SLUG });
    gig.state.down = true;
    gig.asked.length = 0;
    r.clock.at = new Date(r.clock.at.getTime() + 3 * DAY);
    await r.run('dispatch.work', { slug: SLUG });
    expect(gig.asked).toEqual([]);
    expect(r.composed).toHaveLength(2);
  });
});
