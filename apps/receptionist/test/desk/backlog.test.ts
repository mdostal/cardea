// S13.19 (PANT-3242, G5): the install desk backlog and its daily report. Every item, its fired rule,
// category, receptionist, outcome and the waiting flag come from one fold of the item's events, so the live
// list and the report for a closed day show the same item IDs and timelines through every filter, page and
// replay. Only a caller with authority over the whole install may read either, counts included.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerGuards } from '../../src/control/guards.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { MCP_UNTRUSTED_PREFACE } from '../../src/control/untrusted.js';
import { type DeskBacklogRow, deskBacklogReport, listDeskBacklog } from '../../src/desk/backlog.js';
import {
  createDeskRouter,
  type DeskArrival,
  type DeskRouterDeps,
  type StagedArrival,
  withDeskRegistry,
} from '../../src/desk/intake.js';
import { createTokenRecord, createTokenResolver, readOperatorToken } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger } from '../http/support.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const SCREEN = 'second-desk';
const DAY_1 = '2026-01-01';
const DAY_2 = '2026-01-02';
// Outside text and private memory: none of it may show up in the backlog or the report.
const OUTSIDE = [
  'linkedin.com/in/example-',
  'Example Sender',
  '<b>bold</b>',
  'security team',
  '+1 555 0100',
  'CANARY-SCREENER-MEMORY',
  'CANARY-FOLLOWUP-MEMORY',
];

const terminal = {
  confirm: true,
  isTerminal: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)"/.exec(question)?.[1]?.toLowerCase() ?? 'yes',
  askSecret: async () => Secret.of('0'.repeat(64)),
};

const RULES = {
  rules: [
    { id: 'scams', when: { verdict: 'suspect' }, to: SCREEN, category: 'scam' },
    { id: 'leads', when: { source: 'linkedin', class: 'lead' }, to: SLUG, category: 'lead' },
    { id: 'checks', when: { class: 'reverse_call_check' }, to: SLUG, category: 'reverse_call_check' },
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
    SCREEN,
    '--yes',
    '--brand',
    'Second Desk',
    '--blurb',
    'Second.',
    '--no-record-audio',
  ]);
  const file = join(h.home, 'rules.json');
  writeFileSync(file, JSON.stringify(RULES));
  const set = await must(['desk', 'rules', 'set', '--base-revision', '0', '--file', file, '--json']);
  await must(['approve', JSON.parse(set.out).pending_approval.id], terminal);
  await must(['desk', 'connection', 'configure', 'connect', '--account', 'Shared inbox'], terminal);
  const connection = JSON.parse((await must(['desk', 'connection', 'show', '--json'])).out).connection
    .connection_id as string;
  return Object.assign(h, { must, connection });
}

/** Fake receptionists: the screener, the follow-up and the switches the tests flip. */
function receptionists() {
  const world = {
    now: Date.parse(`${DAY_1}T23:58:00.000Z`),
    failDeliver: false,
    failFacts: false,
    memory: { [SCREEN]: OUTSIDE[5], [SLUG]: OUTSIDE[6] },
  };
  let drafts = 0;
  const deps: DeskRouterDeps = {
    async facts(arrival) {
      if (world.failFacts) throw new Error('evidence service down');
      const suspect = /security team/.test(arrival.text);
      return { verdict: suspect ? 'suspect' : 'clear', flags: suspect ? ['impersonation'] : [] };
    },
    classify: async (text) => (/called me/.test(text) ? 'reverse_call_check' : /quote/.test(text) ? 'lead' : 'other'),
    targetState: async () => 'ready',
    targetType: async (slug) => (slug === SCREEN ? 'cautious-screener' : 'incoming-calls'),
    drafts: async () => true,
    async deliver(_slug, _arrival: StagedArrival, ref) {
      if (world.failDeliver) throw new Error('destination crashed');
      return `reply:${ref}`;
    },
    draftFixed: async () => `rpl_${++drafts}`,
    revoke: async () => {},
    quarantine: async () => {},
    now: () => world.now,
  };
  return { world, deps };
}

type Desk = Awaited<ReturnType<typeof install>>;
let h: Desk;
beforeEach(async () => {
  h = await install();
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const arrival = (key: string, who: string, text: string): DeskArrival => ({
  connectionId: h.connection,
  dedupeKey: `item:${key}`,
  profile: `linkedin.com/in/example-${who}`,
  name: 'Example Sender',
  text: `${text} <b>bold</b>`,
});

/**
 * One thread with two arrivals either side of the DAY_1 cutoff, a screening item still waiting, every
 * category, both closed endings, a failed delivery, an unrouted arrival and a replay.
 */
async function busyDesk() {
  const { world, deps } = receptionists();
  const desk = createDeskRouter(h.home, deps);
  const minute = () => {
    world.now += 60_000;
  };
  const ids: Record<string, string> = {};
  ids.lead1 = (await desk.accept(arrival('lead-1', 'a', 'Could I get a quote?'))).item.id; // 23:58
  minute();
  ids.waiting = (await desk.accept(arrival('wait', 'b', 'This is the security team at +1 555 0100.'))).item.id; // 23:59
  minute();
  minute(); // past the DAY_1 cutoff
  ids.lead2 = (await desk.accept(arrival('lead-2', 'a', 'Also a second quote please.'))).item.id; // 00:01
  minute();
  ids.check = (await desk.accept(arrival('check', 'c', 'Someone called me from your number.'))).item.id;
  minute();
  ids.other = (await desk.accept(arrival('other', 'd', 'Just saying hello.'))).item.id;
  minute();
  ids.scam = (await desk.accept(arrival('scam', 'e', 'The security team needs you now.'))).item.id;
  minute();
  await desk.resolve(ids.scam, { finding: 'impersonation' });
  minute();
  ids.vetted = (await desk.accept(arrival('vetted', 'f', 'The security team, really.'))).item.id;
  minute();
  await desk.resolve(ids.vetted, { finding: 'confirmed', check: 'published_directory' });
  minute();
  world.failDeliver = true;
  await expect(desk.accept(arrival('failed', 'g', 'Another quote, please.'))).rejects.toThrow('crashed');
  world.failDeliver = false;
  minute();
  world.failFacts = true;
  await expect(desk.accept(arrival('pending', 'h', 'Hello again.'))).rejects.toThrow('down');
  world.failFacts = false;
  minute();
  // Replays of an earlier item: one row, no change.
  expect((await desk.accept(arrival('lead-1', 'a', 'Could I get a quote?'))).duplicate).toBe(true);
  expect((await desk.accept(arrival('lead-1', 'a', 'Could I get a quote?'))).duplicate).toBe(true);
  const stored = await withDeskRegistry(h.home, (s) =>
    s.all<{ id: string; dedupe_key: string; state: string; hold_reason: string | null; category: string | null }>(
      'select id, dedupe_key, state, hold_reason, category from desk_items',
    ),
  );
  ids.failed = stored.find((r) => r.dedupe_key === 'item:failed')?.id as string;
  ids.pending = stored.find((r) => r.dedupe_key === 'item:pending')?.id as string;
  type Key = 'lead1' | 'waiting' | 'lead2' | 'check' | 'other' | 'scam' | 'vetted' | 'failed' | 'pending';
  return { world, desk, ids: ids as Record<Key, string>, stored, minute };
}

/** Every row of a paged read, following `next` until it ends. */
async function all(read: (cursor: string | undefined) => Promise<{ items: DeskBacklogRow[]; next: string | null }>) {
  const rows: DeskBacklogRow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 50; i += 1) {
    const page = await read(cursor);
    rows.push(...page.items);
    if (page.next === null) return rows;
    cursor = page.next;
  }
  throw new Error('paging did not end');
}

describe('S13.19 desk backlog', () => {
  it('folds one row per item, matching the stored state, with the rule, category, receptionist and outcome', async () => {
    const { ids, stored, world } = await busyDesk();
    const { items, next } = await listDeskBacklog(h.home, { now: world.now });
    expect(next).toBeNull();
    // One row per item, in receipt order; replays add none.
    expect(items.map((r) => r.id)).toEqual([
      ids.lead1,
      ids.waiting,
      ids.lead2,
      ids.check,
      ids.other,
      ids.scam,
      ids.vetted,
      ids.failed,
      ids.pending,
    ]);
    // The fold agrees with what the router stored, for every item.
    for (const row of items) {
      const s = stored.find((r) => r.id === row.id);
      expect([row.status, row.holdReason, row.category]).toEqual([s?.state, s?.hold_reason, s?.category]);
    }
    const by = Object.fromEntries(items.map((r) => [r.id, r]));
    expect(by[ids.lead1]).toMatchObject({
      source: 'linkedin',
      rule: 'leads',
      revision: 1,
      category: 'lead',
      receptionist: SLUG,
      status: 'delivered',
      waiting: false,
      failed: false,
      receivedAt: `${DAY_1}T23:58:00.000Z`,
      updatedAt: `${DAY_1}T23:58:00.000Z`,
    });
    // The replays are in the timeline, but they are not a change.
    expect(by[ids.lead1]?.timeline.map((step: { type: string }) => step.type)).toEqual([
      'received',
      'assigned',
      'delivered',
      'duplicate',
      'duplicate',
    ]);
    expect(by[ids.waiting]).toMatchObject({
      rule: 'scams',
      category: 'scam',
      receptionist: SCREEN,
      status: 'screening',
      waiting: true,
    });
    expect(by[ids.check]).toMatchObject({ rule: 'checks', category: 'reverse_call_check', status: 'delivered' });
    expect(by[ids.other]).toMatchObject({ rule: 'default', category: 'other', status: 'delivered' });
    expect(by[ids.scam]).toMatchObject({ category: 'scam', status: 'quarantined', outcome: 'scam', waiting: false });
    // A hand-off keeps the original category; the receptionist is the follow-up's.
    expect(by[ids.vetted]).toMatchObject({
      rule: 'scams',
      category: 'scam',
      receptionist: SLUG,
      status: 'delivered',
      outcome: 'vetted_real',
      waiting: false,
    });
    expect(by[ids.failed]).toMatchObject({ category: 'lead', status: 'assigned', failed: true, waiting: false });
    expect(by[ids.pending]).toMatchObject({ category: null, rule: null, status: 'received', receptionist: null });
  });

  it('expanding an item shows each step in order with its actor, reason and time; router, screener and operator apart', async () => {
    const { ids, world } = await busyDesk();
    const row = (await listDeskBacklog(h.home, { now: world.now })).items.find((r) => r.id === ids.vetted);
    expect(row?.timeline.map((s) => [s.type, s.actor, s.reason])).toEqual([
      ['received', 'router', null],
      ['screening', 'router', null],
      ['asked', 'screener', null],
      ['handed_off', 'operator', 'independent_confirmation'],
      ['delivered', 'router', null],
      ['notice', 'screener', null],
    ]);
    const seqs = row?.timeline.map((s) => s.seq) ?? [];
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const times = row?.timeline.map((s) => Date.parse(s.at)) ?? [];
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    const scam = (await listDeskBacklog(h.home, { now: world.now })).items.find((r) => r.id === ids.scam);
    expect(scam?.timeline.at(-1)).toMatchObject({
      type: 'quarantined',
      actor: 'operator',
      reason: 'impersonation_confirmed',
    });
  });

  it('filters by category and, independently, by waiting; each filter is a subset of the whole list', async () => {
    const { ids, world } = await busyDesk();
    const everything = (await listDeskBacklog(h.home, { now: world.now })).items;
    const idsOf = (rows: DeskBacklogRow[]) => rows.map((r) => r.id);
    for (const category of ['scam', 'lead', 'reverse_call_check', 'other'] as const) {
      const got = (await listDeskBacklog(h.home, { now: world.now, category })).items;
      expect(idsOf(got)).toEqual(idsOf(everything.filter((r) => r.category === category)));
      expect(got.length).toBeGreaterThan(0);
    }
    expect(idsOf((await listDeskBacklog(h.home, { now: world.now, waiting: true })).items)).toEqual([ids.waiting]);
    expect(idsOf((await listDeskBacklog(h.home, { now: world.now, waiting: false })).items)).toEqual(
      idsOf(everything.filter((r) => r.id !== ids.waiting)),
    );
    expect(idsOf((await listDeskBacklog(h.home, { now: world.now, category: 'scam', waiting: true })).items)).toEqual([
      ids.waiting,
    ]);
    expect((await listDeskBacklog(h.home, { now: world.now, category: 'lead', waiting: true })).items).toEqual([]);
  });

  it('pages by receipt time and id: no item twice or missing, and new arrivals never shift a page', async () => {
    const { world, desk, minute } = await busyDesk();
    const everything = (await listDeskBacklog(h.home, { now: world.now })).items;
    for (const limit of [1, 2, 4]) {
      const paged = await all((cursor) => listDeskBacklog(h.home, { now: world.now, limit, cursor }));
      expect(paged).toEqual(everything);
    }
    const leads = await all((cursor) =>
      listDeskBacklog(h.home, { now: world.now, limit: 1, category: 'lead', cursor }),
    );
    expect(leads.map((r) => r.id)).toEqual(everything.filter((r) => r.category === 'lead').map((r) => r.id));
    // A cursor handed out before a new arrival still names the same place.
    const first = await listDeskBacklog(h.home, { now: world.now, limit: 3 });
    minute();
    const late = (await desk.accept(arrival('late', 'z', 'One more quote.'))).item.id;
    const rest = await all((cursor) =>
      listDeskBacklog(h.home, { now: world.now, limit: 3, cursor: cursor ?? (first.next as string) }),
    );
    expect([...first.items, ...rest].map((r) => r.id)).toEqual([...everything.map((r) => r.id), late]);
  });

  it('the daily report uses the same fold at the cutoff: arrivals and changes once each, plus every waiting item', async () => {
    const { ids, world } = await busyDesk();
    const live = Object.fromEntries((await listDeskBacklog(h.home, { now: world.now })).items.map((r) => [r.id, r]));

    // Day 1 holds the first arrival of the thread and the screening item, each as it stood at midnight.
    const day1 = await deskBacklogReport(h.home, DAY_1);
    expect(day1).toMatchObject({ day: DAY_1, start: `${DAY_1}T00:00:00.000Z`, cutoff: `${DAY_2}T00:00:00.000Z` });
    expect(day1.items.map((r) => r.id)).toEqual([ids.lead1, ids.waiting]);
    expect(day1.items[0]?.timeline.map((s) => s.type)).toEqual(['received', 'assigned', 'delivered']);
    expect(day1.totals).toEqual({
      items: 2,
      categories: { scam: 1, lead: 1, reverse_call_check: 0, other: 0, unrouted: 0 },
      waiting: 1,
    });

    // Day 2: the second arrival of the same thread, everything after it, and the item still waiting. The
    // first arrival's only day-2 steps are replays, so it is not listed again.
    const day2 = await deskBacklogReport(h.home, DAY_2);
    expect(day2.items.map((r) => r.id)).toEqual([
      ids.waiting,
      ids.lead2,
      ids.check,
      ids.other,
      ids.scam,
      ids.vetted,
      ids.failed,
      ids.pending,
    ]);
    expect(new Set(day2.items.map((r) => r.id)).size).toBe(day2.items.length);
    expect(day2.totals).toEqual({
      items: 8,
      categories: { scam: 3, lead: 2, reverse_call_check: 1, other: 1, unrouted: 1 },
      waiting: 1,
    });
    // Same IDs and timelines as the live list for a day that has ended.
    for (const row of day2.items) expect(row).toEqual(live[row.id]);

    // Filters and paging apply to the listed items; totals stay over the whole report.
    const paged = await all((cursor) => deskBacklogReport(h.home, DAY_2, { limit: 2, cursor }));
    expect(paged).toEqual(day2.items);
    const waiting = await deskBacklogReport(h.home, DAY_2, { waiting: true });
    expect(waiting.items.map((r) => r.id)).toEqual([ids.waiting]);
    expect(waiting.totals).toEqual(day2.totals);
    for (const category of ['scam', 'lead', 'reverse_call_check', 'other'] as const) {
      const got = await deskBacklogReport(h.home, DAY_2, { category });
      expect(got.items.map((r) => r.id)).toEqual(day2.items.filter((r) => r.category === category).map((r) => r.id));
    }
    // A day with nothing in it.
    expect((await deskBacklogReport(h.home, '2025-12-31')).totals.items).toBe(0);
    expect(() => deskBacklogReport(h.home, '2026-02-30')).toThrow(RangeError);
  });
});

describe('S13.19 desk backlog on every surface', () => {
  async function surfaces() {
    const operatorToken = readOperatorToken(h.home).reveal();
    const deps = { home: h.home, services: h.services };
    const control = Object.assign(
      async (app: FastifyInstance) => {
        registerGuards(app, { bindHost: '127.0.0.1', env: {} });
        await app.register(createApiPlugin(operations, deps));
      },
      { [Symbol.for('skip-override')]: true },
    );
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: async () => operatorToken,
        resolveBearer: createTokenResolver(h.home),
        listReceptionists: async () => [],
      },
      control,
    });
    await app.ready();
    const api = async (name: string, payload: Record<string, unknown>, token = operatorToken) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/operations/${name}`,
        headers: { ...bearer(token), 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      });
      return { status: res.statusCode, body: res.json(), raw: res.body };
    };
    const mcp = createMcpServer(operations, deps, { scope: 'full' });
    const limited = createMcpServer(operations, deps, {
      scope: 'full',
      token: { id: 'tok_limited', scopes: ['read', 'admin'], receptionists: [SLUG] },
    });
    const close = async () => {
      await app.close();
      await mcp.close();
      await limited.close();
    };
    return { api, mcp, limited, close };
  }

  it('CLI, API and MCP return the same rows; outside text never appears; a bad cursor is refused', async () => {
    const { ids } = await busyDesk();
    const s = await surfaces();
    try {
      const viaApi = await s.api('desk.backlog.list', {});
      expect(viaApi.status).toBe(200);
      const idsApi = viaApi.body.data.items.map((r: { id: string }) => r.id);
      expect(idsApi).toContain(ids.lead2);
      expect(viaApi.body.data.items[0]).toMatchObject({ hold_reason: null, received_at: `${DAY_1}T23:58:00.000Z` });
      const cli = await h.must(['desk', 'backlog', 'list', '--json']);
      expect(JSON.parse(cli.out).items.map((r: { id: string }) => r.id)).toEqual(idsApi);
      const viaMcp = await s.mcp.callTool('desk.backlog.list', {});
      const text = viaMcp.content[0]?.text ?? '{}';
      const body = JSON.parse(
        text.startsWith(MCP_UNTRUSTED_PREFACE) ? text.slice(MCP_UNTRUSTED_PREFACE.length + 1) : text,
      );
      expect(body.data.items.map((r: { id: string }) => r.id)).toEqual(idsApi);

      const report = await s.api('desk.backlog.report', { day: DAY_2, category: 'scam' });
      expect(report.status).toBe(200);
      expect(report.body.data.items.map((r: { id: string }) => r.id)).toEqual([ids.waiting, ids.scam, ids.vetted]);
      expect(report.body.data.totals.waiting).toBe(1);
      const cliReport = await h.must(['desk', 'backlog', 'report', '--day', DAY_2, '--json']);
      expect(JSON.parse(cliReport.out).totals).toEqual(report.body.data.totals);

      // Redaction: no sender name, profile, message text or private memory in anything returned.
      for (const out of [viaApi.raw, report.raw, cli.out, cliReport.out, text])
        for (const secret of OUTSIDE) expect(out).not.toContain(secret);

      const bad = await s.api('desk.backlog.list', { cursor: 'not-a-cursor' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('invalid_input');
      const badDay = await s.api('desk.backlog.report', { day: '2026-02-30' });
      expect(badDay.status).toBe(400);
    } finally {
      await s.close();
    }
  });

  it('a token or session scoped to some receptionists is refused, counts included, over the API and MCP', async () => {
    await busyDesk();
    const s = await surfaces();
    try {
      const { token } = createTokenRecord(h.home, {
        name: 'studio-only',
        scopes: ['read', 'admin'],
        receptionists: [SLUG],
      });
      for (const [name, args] of [
        ['desk.backlog.list', {}],
        ['desk.backlog.list', { waiting: true }],
        ['desk.backlog.report', {}],
        ['desk.backlog.report', { day: DAY_2, category: 'scam' }],
      ] as const) {
        const res = await s.api(name, args, token.reveal());
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: { code: 'forbidden', message: 'forbidden' } });
        const result = await s.limited.callTool(name, args);
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain('forbidden');
        expect(result.content[0]?.text).not.toMatch(/items|totals|waiting/);
      }
    } finally {
      await s.close();
    }
  });
});
