// PANT-3326 (PANT-3315 part 2): asking a partner for a one-pager ends in a draft email that is held until
// the operator approves it. The ask is a dispatch of one person, so it obeys the connection's autonomy
// mode and the same refusals as any dispatch. Fakes only: no mail is sent, no model.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Autonomy } from '../../src/channels/autonomy.js';
import { ONE_PAGER_SOURCE, ONE_PAGER_SUBJECT } from '../../src/dispatch/one-pager.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { markOutreach } from '../../src/replies/outreach.js';
import { listHeldReplies } from '../../src/replies/store.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';
import { type ConnectionSpec, fakeComposer, SLUG, storeConnections, withStore } from './support.js';

let h: FakeInstall;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const PARTNER = 'quinn@northbridge-partners.example';

function rig(connection: ConnectionSpec = { autonomy: 'approve_before_send' }, mail = true) {
  const composer = fakeComposer(h.home);
  const services = {
    ...h.services,
    dispatch: mail ? { mail: composer.composer } : {},
  } as OperationServices;
  const ready = withStore(h.home, (store) => storeConnections(store, [connection]));
  const run = async <T = any>(name: string, input: Record<string, unknown>): Promise<T> => {
    await ready;
    const ctx = createOperationContext({ home: h.home, via: 'cli', confirmedVia: 'prompt', services });
    return (await operations.invoke(ctx, name, input, { confirmed: true })) as T;
  };
  const ask = (input: Record<string, unknown> = {}) =>
    run('dispatch.one_pager', { slug: SLUG, to: PARTNER, name: 'Quinn Harper', ...input });
  return { ...composer, run, ask };
}

describe('a one-pager request is a held draft email', () => {
  it('holds one draft in the default wording, and sends nothing', async () => {
    const r = rig();
    const out = await r.ask();
    expect(out).toMatchObject({ state: 'drafted', skip_reason: null, send: 'on_approval' });
    expect(out.reply).toMatch(/^rpl_/);
    expect(out.next).toBe(`cardea replies show ${SLUG} ${out.reply}`);

    expect(r.composed).toHaveLength(1);
    const [mail] = r.composed;
    expect(mail).toMatchObject({ connection: 'channel.gmail', to: PARTNER, subject: ONE_PAGER_SUBJECT });
    expect(mail?.text).toMatch(/^Hi Quinn Harper,/);
    expect(mail?.text).toMatch(/one-pager/);

    const held = await withStore(h.home, (store) => listHeldReplies(store));
    expect(held.map((x) => [x.id, x.state])).toEqual([[out.reply, 'held']]);

    // It is a dispatch of one from partner_intake, readable like any other, and nothing was sent.
    const { dispatches } = await r.run('dispatch.list', { slug: SLUG });
    expect(dispatches.map((d: { source: string; people: number }) => [d.source, d.people])).toEqual([
      [ONE_PAGER_SOURCE, 1],
    ]);
    const { outcomes } = await r.run('outcomes.list', { slug: SLUG });
    expect(outcomes.map((o: { kind: string }) => o.kind)).toEqual(['dispatched']);
  });

  it('uses the operator’s own subject and wording, with the name filled in', async () => {
    const r = rig();
    await r.ask({ subject: 'Our call today', wording: 'Hello {name}, a one-pager would help.' });
    expect(r.composed.map((m) => [m.subject, m.text])).toEqual([
      ['Our call today', 'Hello Quinn Harper, a one-pager would help.'],
    ]);
  });
});

describe('what a one-pager request refuses', () => {
  it.each<[Autonomy, string]>([['observe_only', 'observe_only']])(
    'a connection in %s prepares nothing',
    async (autonomy, reason) => {
      const r = rig({ autonomy });
      const out = await r.ask();
      expect(out).toMatchObject({ state: 'skipped', skip_reason: reason, reply: null });
      expect(r.composed).toEqual([]);
    },
  );

  it('a second ask while the first waits is skipped: one draft per person', async () => {
    const r = rig();
    await r.ask();
    const again = await r.ask();
    expect(again).toMatchObject({ state: 'skipped', skip_reason: 'already_active', reply: null });
    expect(r.composed).toHaveLength(1);
  });

  it('a person left to another tool is not asked', async () => {
    const r = rig();
    await withStore(h.home, (store) => markOutreach(store, PARTNER, true));
    expect(await r.ask()).toMatchObject({ state: 'skipped', skip_reason: 'marked_other_tool' });
    expect(r.composed).toEqual([]);
  });

  it('refuses an address that is not email, and a connection the receptionist does not have', async () => {
    const r = rig();
    await expect(r.ask({ to: 'not-an-address' })).rejects.toThrow(/email address/);
    await expect(r.ask({ connection: 'channel.gmail:work' })).rejects.toThrow(/no connection channel.gmail:work/);
    await expect(r.ask({ connection: 'channel.linkedin-paste' })).rejects.toThrow(/does not use/);
    expect(r.composed).toEqual([]);
  });

  it('a process with no mail connection leaves the ask queued for the running service', async () => {
    const r = rig({ autonomy: 'approve_before_send' }, false);
    expect(await r.ask()).toMatchObject({ state: 'queued', reply: null });
    expect(r.composed).toEqual([]);
  });
});
