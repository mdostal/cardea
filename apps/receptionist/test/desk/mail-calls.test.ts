// S13.20 (PANT-3243, D103): shared mail and incoming calls through the install desk. A replayed mail page
// gives one decision per message and never moves the cursor back; a replayed call webhook gives one
// answer; a decision that runs past its budget falls back to the approved default once; a call line with
// no call connection, or any receptionist other than the line's entry, answers exactly as before.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PHONE_TWILIO_ID } from '../../src/adapters/channel/phone-twilio/adapter.js';
import {
  activeDeskConnection,
  createDeskRouter,
  type DeskRouterDeps,
  deskMailCursor,
  deskReplyRef,
  drainDeskConnection,
  enrollDeskConnection,
  readDeskItem,
} from '../../src/desk/intake.js';
import type { HomePath } from '../../src/home/resolve.js';
import { deskCallAnswer } from '../../src/phone/desk-calls.js';
import { parseSlug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const OTHER = 'second-desk';
const terminal = {
  confirm: true,
  isTerminal: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)"/.exec(question)?.[1]?.toLowerCase() ?? 'yes',
  askSecret: async () => Secret.of('0'.repeat(64)),
};

const RULES = {
  rules: [
    { id: 'scams', when: { verdict: 'suspect' }, to: OTHER, category: 'scam' },
    { id: 'attested', when: { source: 'call', sender_flag: 'carrier_attested' }, to: OTHER, category: 'lead' },
    { id: 'mail', when: { source: 'mail' }, to: OTHER, category: 'other' },
  ],
  default: SLUG,
};

async function install() {
  const h = fakeInstall();
  const must = async (argv: string[], as: Parameters<FakeInstall['run']>[1] = {}) => {
    const run = await h.run(argv, as);
    if (run.err !== '' || run.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${run.err}`);
    return run;
  };
  await must(['init', '--answers', h.answersFile(NO_PHONE)]);
  await must([
    'receptionist',
    'add',
    OTHER,
    '--yes',
    '--brand',
    'Second Desk',
    '--blurb',
    'Second.',
    '--no-record-audio',
  ]);
  return Object.assign(h, { must });
}

async function approveRules(h: FakeInstall, rules: unknown = RULES) {
  const file = join(h.home, `rules-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(rules));
  const set = await h.run(['desk', 'rules', 'set', '--base-revision', '0', '--file', file, '--json']);
  expect(set.err).toBe('');
  const id = JSON.parse(set.out).pending_approval.id as string;
  expect((await h.run(['approve', id], terminal)).err).toBe('');
}

async function bindPhone(home: HomePath, slug: string, routeId: string) {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error('slug');
  const system = await openSystemStore(home);
  try {
    const row = await system.getReceptionist(parsed.slug);
    if (row === undefined) throw new Error('no receptionist');
    await system.ensureRouteBinding({ routeId, receptionistId: row.id, adapterId: PHONE_TWILIO_ID });
  } finally {
    await system.close();
  }
}

/** A router with fake facts and a delivery log keyed by ref, idempotent as the real one must be. */
function rig(home: HomePath, over: Partial<DeskRouterDeps> = {}) {
  const delivered = new Map<string, { slug: string; source: string; count: number }>();
  const deps: DeskRouterDeps = {
    facts: async () => ({ verdict: 'clear', flags: [] }),
    classify: async () => 'unknown',
    targetState: async () => 'ready',
    deliver: async (slug, _arrival, ref, source) => {
      const seen = delivered.get(ref);
      if (seen) seen.count++;
      else delivered.set(ref, { slug, source, count: 1 });
      return `reply-${ref}`;
    },
    targetType: async () => undefined,
    drafts: async () => false,
    draftFixed: async () => {
      throw new Error('no screener here');
    },
    revoke: async () => {},
    quarantine: async () => {},
    ...over,
  };
  return { router: createDeskRouter(home, deps), delivered };
}

type DeskInstall = Awaited<ReturnType<typeof install>>;
let h: DeskInstall;
beforeEach(async () => {
  h = await install();
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const page = (connectionId: string, over: Record<string, unknown> = {}) => ({
  connectionId,
  mailbox: 'INBOX',
  uidValidity: '100',
  next: 7,
  messages: [
    { uid: 5, from: 'Sender@Example.test', name: 'Sender One', text: 'Hello there.' },
    { uid: 6, from: 'other@example.test', name: 'Sender Two', text: 'A question.' },
  ],
  ...over,
});

describe('S13.20 shared mail through the desk', () => {
  it('routes each message of a page once; a replayed or stale page decides nothing and keeps the cursor', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, 'shared-mail', undefined, 'mail');
    const { router, delivered } = rig(h.home);
    const first = await router.acceptMailPage(page(connection.connectionId));
    expect(first.cursor).toEqual({ mailbox: 'INBOX', uidValidity: '100', next: 7 });
    expect(first.results.map((r) => [r.duplicate, r.item.state, r.item.source, r.item.destination])).toEqual([
      [false, 'delivered', 'mail', OTHER],
      [false, 'delivered', 'mail', OTHER],
    ]);
    const replay = await router.acceptMailPage(page(connection.connectionId));
    expect(replay.results.map((r) => r.duplicate)).toEqual([true, true]);
    expect(replay.results.map((r) => r.item.id)).toEqual(first.results.map((r) => r.item.id));
    // A page read from an older cursor never moves it back.
    const stale = await router.acceptMailPage(
      page(connection.connectionId, { next: 6, messages: [page('x').messages[0]] }),
    );
    expect(stale.results[0]?.duplicate).toBe(true);
    expect(await deskMailCursor(h.home, connection.connectionId, 'INBOX')).toMatchObject({ next: 7 });
    expect([...delivered.values()]).toEqual([
      { slug: OTHER, source: 'mail', count: 1 },
      { slug: OTHER, source: 'mail', count: 1 },
    ]);
    for (const result of first.results) {
      const events = (await readDeskItem(h.home, result.item.id))?.events ?? [];
      expect(events.filter((e) => e.type === 'assigned')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'delivered')).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain('example.test');
    }
    // A new UIDVALIDITY is a new mailbox epoch: the same uid is a new message.
    const epoch = await router.acceptMailPage(
      page(connection.connectionId, {
        uidValidity: '101',
        next: 2,
        messages: [{ uid: 1, from: 'a@example.test', name: 'A', text: 'New.' }],
      }),
    );
    expect(epoch.results[0]?.duplicate).toBe(false);
    expect(epoch.cursor).toEqual({ mailbox: 'INBOX', uidValidity: '101', next: 2 });
  });

  it('keeps an item whose delivery crashed pending with the cursor committed; resume delivers it once', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, 'shared-mail', undefined, 'mail');
    const crashing = rig(h.home, {
      deliver: async () => {
        throw new Error('destination down');
      },
    });
    const crashed = await crashing.router.acceptMailPage(page(connection.connectionId));
    expect(crashed.results.map((r) => r.item.state)).toEqual(['assigned', 'assigned']);
    expect(await deskMailCursor(h.home, connection.connectionId, 'INBOX')).toMatchObject({ next: 7 });
    const healthy = rig(h.home, { now: () => Date.now() + 120_000 });
    await healthy.router.resume();
    await healthy.router.resume();
    for (const result of crashed.results) {
      expect((await readDeskItem(h.home, result.item.id))?.item.state).toBe('delivered');
      expect(healthy.delivered.get(deskReplyRef(result.item.id))?.count).toBe(1);
    }
  });

  it('holds a mail item whose rule names a screener for the operator; the screener drafts nothing', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, 'shared-mail', undefined, 'mail');
    const drafted: string[] = [];
    const { router, delivered } = rig(h.home, {
      targetType: async () => 'cautious-screener',
      drafts: async () => true,
      draftFixed: async (_slug, _arrival, ref) => {
        drafted.push(ref);
        return `draft-${ref}`;
      },
    });
    const result = await router.acceptMailPage(page(connection.connectionId));
    expect(result.results.map((r) => [r.item.state, r.item.holdReason, r.item.screener])).toEqual([
      ['held', 'destination_refused', null],
      ['held', 'destination_refused', null],
    ]);
    expect(drafted).toEqual([]);
    expect(delivered.size).toBe(0);
  });

  it('refuses bad uids and a page on a connection of another provider', async () => {
    await approveRules(h);
    const mail = await enrollDeskConnection(h.home, 'shared-mail', undefined, 'mail');
    const { router } = rig(h.home);
    await expect(
      router.acceptMailPage(
        page(mail.connectionId, { messages: [{ uid: 0, from: 'a@example.test', name: 'A', text: 'x' }] }),
      ),
    ).rejects.toThrow();
    const call = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    await expect(router.acceptMailPage(page(call.connectionId))).rejects.toThrow();
  });
});

const call = (connectionId: string, over: Record<string, unknown> = {}) => ({
  connectionId,
  callId: 'CA0001',
  caller: 'contact-1',
  flags: ['carrier_attested'],
  verdict: 'clear' as const,
  ...over,
});

describe('S13.20 incoming calls through the desk', () => {
  it('answers a replayed call webhook once, even from two routers at the same time', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    const a = rig(h.home);
    const b = rig(h.home);
    const [one, two] = await Promise.all([
      a.router.admitCall(call(connection.connectionId)),
      b.router.admitCall(call(connection.connectionId)),
    ]);
    expect(one.answer).toBe(OTHER);
    expect(two.answer).toBe(OTHER);
    expect(one.item.id).toBe(two.item.id);
    const again = await a.router.admitCall(call(connection.connectionId, { flags: ['claimed'] }));
    expect(again).toMatchObject({ answer: OTHER, duplicate: true });
    const shown = await readDeskItem(h.home, one.item.id);
    expect(shown?.item).toMatchObject({ source: 'call', answer: OTHER, rule: 'attested', state: 'delivered' });
    expect(shown?.events.filter((e) => e.type === 'assigned')).toHaveLength(1);
    expect(shown?.events.filter((e) => e.type === 'held')).toHaveLength(0);
    expect(a.delivered.size + b.delivered.size).toBe(0);
    expect(JSON.stringify(shown)).not.toContain('contact-1');
  });

  it('falls back to the approved default once when the decision runs past its budget', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    let release: () => void = () => {};
    const slow = rig(h.home, {
      targetState: () =>
        new Promise((resolve) => {
          release = () => resolve('ready');
        }),
    });
    // The decision is still open here (release has not run), so an answer at all is the default taking over.
    // No clock: a loaded machine took two seconds over this and the check failed (PANT-3762).
    const answered = await slow.router.admitCall(call(connection.connectionId), { budgetMs: 50 });
    expect(answered.answer).toBe(SLUG);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const shown = await readDeskItem(h.home, answered.item.id);
    expect(shown?.item).toMatchObject({ answer: SLUG, state: 'held', holdReason: 'decision_timeout' });
    expect(shown?.events.filter((e) => e.type === 'held')).toHaveLength(1);
    expect(shown?.events.filter((e) => e.type === 'assigned')).toHaveLength(0);
    const replay = await rig(h.home).router.admitCall(call(connection.connectionId));
    expect(replay).toMatchObject({ answer: SLUG, duplicate: true });
  });

  it('holds a suspect call and answers an unavailable destination with the default', async () => {
    await approveRules(h);
    const connection = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    const { router } = rig(h.home);
    const suspect = await router.admitCall(call(connection.connectionId, { callId: 'CA0002', verdict: 'suspect' }));
    expect(suspect.answer).toBe(SLUG);
    expect((await readDeskItem(h.home, suspect.item.id))?.item).toMatchObject({ state: 'held', holdReason: 'suspect' });
    const away = rig(h.home, { targetState: async (slug) => (slug === OTHER ? 'unavailable' : 'ready') });
    const unavailable = await away.router.admitCall(call(connection.connectionId, { callId: 'CA0003' }));
    expect(unavailable.answer).toBe(SLUG);
    expect((await readDeskItem(h.home, unavailable.item.id))?.item.state).toBe('held');
  });

  it('refuses a call on a mail or drained connection, a bad call id, and a LinkedIn arrival on a call line', async () => {
    await approveRules(h);
    const mail = await enrollDeskConnection(h.home, 'shared-mail', undefined, 'mail');
    const { router } = rig(h.home);
    await expect(router.admitCall(call(mail.connectionId))).rejects.toThrow();
    const line = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    await expect(router.admitCall(call(line.connectionId, { callId: 'bad id/../' }))).rejects.toThrow();
    await expect(
      router.accept({ connectionId: line.connectionId, dedupeKey: 'item:1', profile: 'p', name: 'n', text: 't' }),
    ).rejects.toThrow();
    await drainDeskConnection(h.home, undefined, 'call');
    await expect(router.admitCall(call(line.connectionId))).rejects.toThrow();
  });
});

describe('S13.20 the phone desk port', () => {
  it('answers undefined in single-owner mode and for any receptionist but the line entry', async () => {
    await approveRules(h);
    const ask = { callSid: 'CA0100', contactId: 'contact-1', assurance: 'carrier_attested' as const };
    expect(await deskCallAnswer(h.home, SLUG)(ask)).toBeUndefined();
    await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    expect(await deskCallAnswer(h.home, OTHER)(ask)).toBeUndefined();
  });

  it("gives another receptionist's phone route only when the rules send the call there and it can take it", async () => {
    await approveRules(h);
    const line = await enrollDeskConnection(h.home, SLUG, undefined, 'call');
    // No phone route on the destination: it cannot take the call, the line's entry answers.
    const port = deskCallAnswer(h.home, SLUG);
    expect(await port({ callSid: 'CA0200', contactId: 'contact-1', assurance: 'carrier_attested' })).toBeUndefined();
    await bindPhone(h.home, OTHER, 'route-second-desk');
    expect(await port({ callSid: 'CA0201', contactId: 'contact-2', assurance: 'carrier_attested' })).toBe(
      'route-second-desk',
    );
    // Replayed: the same answer.
    expect(await port({ callSid: 'CA0201', contactId: 'contact-2', assurance: 'claimed' })).toBe('route-second-desk');
    // A claimed number matches no rule: the default (this line's own receptionist) answers.
    expect(await port({ callSid: 'CA0202', contactId: 'contact-3', assurance: 'claimed' })).toBeUndefined();
    expect((await activeDeskConnection(h.home, 'call'))?.connectionId).toBe(line.connectionId);
  });

  it('shows the call connection and the answer through the CLI', async () => {
    await approveRules(h);
    const enroll = await h.run(
      ['desk', 'connection', 'configure', 'connect', '--account', SLUG, '--provider', 'call'],
      terminal,
    );
    expect(enroll.err).toBe('');
    const shown = JSON.parse((await h.must(['desk', 'connection', 'show', '--provider', 'call', '--json'])).out);
    expect(shown.connection).toMatchObject({ provider: 'call', account: SLUG, state: 'active' });
    const linkedin = JSON.parse((await h.must(['desk', 'connection', 'show', '--json'])).out);
    expect(linkedin.connection).toBeNull();
    const answered = await rig(h.home).router.admitCall(call(shown.connection.connection_id));
    const item = JSON.parse((await h.must(['desk', 'item', 'show', answered.item.id, '--json'])).out);
    expect(item.item).toMatchObject({ source: 'call', answer: OTHER });
  });
});
