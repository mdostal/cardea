// PANT-4311 (s45-order): each meeting service has its own order of the ways in. What the operator reads and changes, and
// what a real install then does with it: the whole service over scripted joiners. Invented links only.
import { afterEach, describe, expect, it } from 'vitest';
import { noteTry } from '../../src/meetings/way-claims.js';
import { RECOMMENDED_ORDERS } from '../../src/settings/schema.js';
import { readSettings } from '../../src/settings/service.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedJoinStep } from '../support/scripted-joiner.js';
import {
  LINK,
  LINK_JOINER,
  type MeetingsHome,
  type MeetingsHomeOptions,
  meetingsHome,
  person,
  SPARE_JOINER,
} from './meetings-home.js';

const FAILED: ScriptedJoinStep = { state: 'failed', reason: 'provider_error' };
/** What an MCP client reads, after the line about `untrusted`. */
const said = (answer: { content: { text?: string }[] }) =>
  JSON.parse((answer.content[0]?.text ?? '').replace(/^[^{]*/, ''));
const ZOOM = 'meetings.orders.zoom';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function rig(opts: MeetingsHomeOptions = {}) {
  const home = await meetingsHome(opts);
  h = home;
  const set = (key: string, value: string) => home.must(['settings', 'set', SLUG, key, value], person);
  const settings = () => home.withStore(async (_meetings, store) => (await readSettings(store)).document.meetings);
  const ways = async (service = 'zoom') =>
    (await home.api('meetings.ways', { slug: SLUG })).body.data.services.find(
      (one: { service: string }) => one.service === service,
    );
  const open = async () => {
    const service = await home.start();
    let id = '';
    return {
      service,
      join: async (way_in = LINK) => {
        const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in });
        expect(joined.status, JSON.stringify(joined.body)).toBe(200);
        id = joined.body.data.id;
        return id;
      },
      show: async () => (await service.call('meetings.show', { slug: SLUG, id })).body.data.meeting,
      tried: async () =>
        (await service.call('meetings.show', { slug: SLUG, id })).body.data.meeting.ways_tried.map(
          ({ way, came }: { way: string; came: string }) => [way, came],
        ),
    };
  };
  return { home, set, settings, ways, open };
}

describe('the order of the ways into the meetings of each service (PANT-4311)', () => {
  it('is read and changed by command, API and MCP, with what each way still needs; a change waits for a yes', async () => {
    const { home, settings, ways } = await rig({ newOrders: true });
    const zoom = await ways();
    expect(zoom).toMatchObject({ setting: ZOOM, order: 'own', offered: false, notes: false });
    expect(zoom.ways.map((one: { way: string }) => one.way)).toEqual(RECOMMENDED_ORDERS.zoom);
    expect(zoom.ways.map((one: { set_up: boolean }) => one.set_up)).toEqual([false, false, true, false]);
    expect(zoom.ways[1].needs).toContain(`cardea meetings joiners add ${SLUG} ${SPARE_JOINER}`);
    expect(zoom.ways[3].needs).toContain('Nothing in this version of Cardea does that for Zoom yet');

    const all = (await home.api('meetings.ways', { slug: SLUG })).body.data;
    const cli = await home.must(['meetings', 'ways', SLUG, '--json']);
    expect(JSON.parse(cli.out)).toEqual(all);
    const viaMcp = await home.mcp.callTool('meetings.ways', { slug: SLUG });
    expect(said(viaMcp)).toMatchObject({ data: all });

    const change = { slug: SLUG, key: ZOOM, value: 'hosted,dial_in' };
    const asked = await home.api('settings.set', change);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const { id } = asked.body.data.pending_approval;
    const again = await home.mcp.callTool('settings.set', change);
    expect(said(again)).toMatchObject({ data: { pending_approval: { id } } });
    expect((await settings())?.orders?.zoom).toEqual(RECOMMENDED_ORDERS.zoom);
    expect(await home.approvals.approve(id, 'operator-example')).toMatchObject({ ok: true });
    expect((await settings())?.orders?.zoom).toEqual(['hosted', 'dial_in']);

    // By command: a person at the terminal, not a script.
    const script = await home.run(['settings', 'set', SLUG, ZOOM, 'dial_in', '--yes'], { isTerminal: false });
    expect(script.exitCode).not.toBe(0);
    await home.must(['settings', 'set', SLUG, ZOOM, 'dial_in'], person);
    expect((await ways()).ways.map((one: { way: string }) => one.way)).toEqual(['dial_in']);
  });

  it('a receptionist from before goes on as it did, also with a hosted bot, and is offered the new order', async () => {
    const { home, set, settings, ways, open } = await rig();
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    const before = await settings();
    expect(before?.orders).toBeUndefined();
    expect(await ways()).toMatchObject({
      order: 'general',
      offered: true,
      recommended: RECOMMENDED_ORDERS.zoom,
      ways: [{ way: 'dial_in' }, { way: 'browser' }, { way: 'hosted' }],
    });

    home.link.script(FAILED);
    const live = await open();
    const id = await live.join();
    await expect.poll(live.tried).toEqual([
      ['dial_in', 'not_set_up'],
      [LINK_JOINER, 'provider_error'],
      [SPARE_JOINER, 'joined'],
    ]);
    // Nothing changed by itself; the offered order is a change like any other.
    expect(await settings()).toEqual(before);
    await live.service.call('meetings.leave', { slug: SLUG, id });
    await set(ZOOM, RECOMMENDED_ORDERS.zoom.join());
    expect(await ways()).toMatchObject({ order: 'own', offered: false });
    // One that chose an order of its own keeps that one too.
    await set(ZOOM, 'default');
    await set('meetings.order', 'hosted,browser');
    expect((await ways()).ways.map((one: { way: string }) => one.way)).toEqual(['hosted', 'browser']);
  });

  it('a way that is not set up is passed over with its reason, and that is no failure', async () => {
    const { home, set, open } = await rig({ newOrders: true });
    await home.addJoiner(SPARE_JOINER);
    await set(ZOOM, 'dial_in,feed,hosted,this_computer');
    const live = await open();
    await live.join();
    await expect.poll(live.tried).toEqual([
      ['dial_in', 'not_set_up'],
      ['feed', 'not_set_up'],
      [SPARE_JOINER, 'joined'],
    ]);
    const { state, reason, ways_tried } = await live.show();
    expect([state, reason]).toEqual(['in_meeting', null]);
    expect(ways_tried[0].says).toBe('nothing is set up for it');
  });

  it('a lost sign-in: the next way is tried, and the operator is told once', async () => {
    const chat = newProbe();
    const { home, open } = await rig({ adapters: [textChannel(CHAT, chat)] });
    await home.must(['channels', 'connect', SLUG, CHAT], person);
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    home.link.script({ state: 'refused', reason: 'sign_in_required' });
    const live = await open();
    await live.join();
    await expect.poll(live.tried).toEqual([
      ['dial_in', 'not_set_up'],
      [LINK_JOINER, 'sign_in_required'],
      [SPARE_JOINER, 'joined'],
    ]);
    const told = () => chat.notices.filter(({ text }) => text.includes('not signed in to the meeting service'));
    await expect.poll(() => told().length).toBe(1);
  });

  it('a planned meeting says how it is gone into, what is possible there and why nothing earlier is used', async () => {
    const { home } = await rig({ newOrders: true });
    const row = async (id: string) => {
      const all = (await home.api('meetings.list', { slug: SLUG })).body.data.meetings;
      const one = (await home.api('meetings.show', { slug: SLUG, id })).body.data.meeting;
      const viaMcp = said(await home.mcp.callTool('meetings.show', { slug: SLUG, id }));
      const { goes_in } = all.find((each: { id: string }) => each.id === id);
      expect(one.goes_in).toEqual(goes_in);
      expect(viaMcp.data.meeting.goes_in).toEqual(goes_in);
      return goes_in;
    };
    const id = await home.hold({ target: { link: LINK } });
    const none = await row(id);
    expect(none).toMatchObject({ way: null, hears: false, speaks: false, names: false });
    expect(none.helps.join()).toMatch(/phone number.*Start a meeting/);

    await home.addJoiner(SPARE_JOINER);
    expect(await row(id)).toMatchObject({
      way: 'hosted',
      hears: true,
      speaks: true,
      names: true,
      passed: [{ way: 'dial_in', says: 'nothing is set up for it' }],
      helps: [],
    });
  });

  it('at the door: the operator is told at once, one time, and every surface says it', async () => {
    const chat = newProbe();
    const { home, open } = await rig({ adapters: [textChannel(CHAT, chat)] });
    await home.must(['channels', 'connect', SLUG, CHAT], person);
    await home.addJoiner();
    home.link.script({ state: 'hold', waiting: true });
    const live = await open();
    await live.join();
    await expect.poll(async () => (await live.show()).goes_in.at_door).toBe(true);
    expect((await live.show()).goes_in).toMatchObject({
      way: 'browser',
      says: expect.stringContaining('has to let it in'),
    });
    const told = () => chat.notices.filter(({ text }) => text.includes('Only its organiser can let me in'));
    await expect.poll(() => told().length).toBe(1);
    home.link.admit();
    await expect.poll(async () => (await live.show()).state).toBe('in_meeting');
    expect((await live.show()).goes_in).toMatchObject({ way: 'browser', at_door: false });
    expect(home.link.joinCalls).toBe(1);
  });

  it('a locked meeting: told once what the organiser has to do, and not tried again', async () => {
    const chat = newProbe();
    const { home, open } = await rig({ adapters: [textChannel(CHAT, chat)] });
    await home.must(['channels', 'connect', SLUG, CHAT], person);
    await home.addJoiner();
    home.link.script({ state: 'refused', reason: 'locked' });
    const live = await open();
    await live.join();
    await expect.poll(async () => (await live.show()).state).toBe('failed');
    expect((await live.show()).fix).toContain('unlock');
    expect((await live.show()).goes_in).toBeNull();
    await expect.poll(() => chat.notices.filter(({ text }) => text.includes('has to unlock it')).length).toBe(1);
    expect(home.link.joinCalls).toBe(1);
  });

  it("a person's no: no other way goes in, and no transcript is looked for", async () => {
    const { home, open } = await rig();
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    home.link.script({ state: 'refused', reason: 'not_admitted' });
    const live = await open();
    const id = await live.join();
    await expect.poll(() => home.states()).toEqual([['failed', 'not_admitted']]);
    expect(home.spare.joinCalls).toBe(0);
    expect(await live.show()).toMatchObject({ nothing_more: expect.stringContaining('Somebody did not let it in') });
    const asked = await live.service.call('meetings.transcript.fetch', { slug: SLUG, id });
    expect(asked.status, JSON.stringify(asked.body)).toBe(400);
    const status = await live.service.call('meetings.transcript.status', { slug: SLUG, id });
    expect(status.body.data).toMatchObject({ can_ask: false });
  });

  it('a way that only listens is passed over where the receptionist takes part, and the page says why', async () => {
    const { home, set, ways, open } = await rig({ newOrders: true, kinds: { [LINK_JOINER]: 'feed' } });
    Object.assign(home.link.abilities, { listens_only: true });
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    await set(ZOOM, 'feed,hosted');
    const row = async () => (await ways()).ways[0];
    expect(await row()).toMatchObject({ set_up: true, skipped_because: expect.stringContaining('It only listens') });
    const live = await open();
    await live.join();
    await expect.poll(live.tried).toEqual([
      [LINK_JOINER, 'only_listens'],
      [SPARE_JOINER, 'joined'],
    ]);
    expect(home.link.joinCalls).toBe(0);
    await set('meetings.stance', 'notes');
    expect(await row()).toMatchObject({ skipped_because: null });
  });

  it.each([false, true])('a restart at the door shows how it is now, not how it was: waiting %s', async (waiting) => {
    const { home, open } = await rig();
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    const id = await home.hold({ startsAt: new Date(Date.now() - 5 * 60_000).toISOString(), target: { link: LINK } });
    // It was killed at the door of the second way, after the first one had failed.
    const past = Date.now() - 2 * 60_000;
    await home.withStore(async (meetings, store) => {
      await meetings.move(id, 'scheduled', { reason: 'operator' });
      await meetings.move(id, 'joining', { joinerId: LINK_JOINER });
      await store.run("insert into meeting_runs (meeting_id, purpose, updated_at) values (?, 'conversation', ?)", [
        id,
        new Date(past).toISOString(),
      ]);
      await noteTry(store, id, { way: 'dial_in', came: 'not_set_up' }, past);
      await noteTry(store, id, { way: SPARE_JOINER, came: 'provider_error' }, past);
      await noteTry(store, id, { way: LINK_JOINER, came: 'waiting' }, past);
    });
    home.link.script({ state: 'hold', waiting });
    const live = await open();
    await expect.poll(() => home.link.joinCalls).toBe(1);
    const row = async () => (await live.service.call('meetings.show', { slug: SLUG, id })).body.data.meeting.goes_in;
    await expect.poll(async () => (await row()).at_door).toBe(waiting);
    expect(await row()).toMatchObject({
      way: 'browser',
      passed: [{ way: 'dial_in', says: 'nothing is set up for it' }],
    });
  });

  it('a restart while a way is live: the old one is told to go before another one starts', async () => {
    const { home, open } = await rig();
    await home.addJoiner();
    await home.addJoiner(SPARE_JOINER);
    const order: string[] = [];
    for (const [name, joiner] of Object.entries({ link: home.link, spare: home.spare })) {
      const { join, leave } = joiner;
      joiner.join = (...given) => {
        order.push(`${name} in`);
        return join.apply(joiner, given);
      };
      joiner.leave = (...given) => {
        order.push(`${name} out`);
        return leave.apply(joiner, given);
      };
    }
    // A service was killed in the meeting some time ago: its row is still there.
    const id = await home.hold({ startsAt: new Date(Date.now() - 5 * 60_000).toISOString(), target: { link: LINK } });
    await home.withStore(async (meetings) => {
      await meetings.move(id, 'scheduled', { reason: 'operator' });
      await meetings.move(id, 'joining', { joinerId: LINK_JOINER });
      await meetings.move(id, 'in_meeting', { joinerId: LINK_JOINER });
    });
    home.link.script(FAILED);
    const live = await open();
    await expect.poll(() => home.states().then(([one]) => one?.[0])).not.toBe('joining');
    if ((await home.states())[0]?.[0] !== 'in_meeting') await live.join();
    await expect.poll(() => order.at(-1)).toBe('spare in');
    expect(order.indexOf('link out')).toBe(0);
    // Each way that went in was told to go before the next one.
    const inside = new Set<string>();
    for (const step of order) {
      const [name = '', what] = step.split(' ');
      if (what === 'out') inside.delete(name);
      else {
        expect([...inside], order.join(', ')).toEqual([]);
        inside.add(name);
      }
    }
  });
});
