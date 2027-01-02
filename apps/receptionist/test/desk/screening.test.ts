// S13.18 (PANT-3241, D103, D88, D38, G3, G4, G7): a suspected arrival goes to a cautious screener, which may
// only draft one fixed question, record a clarification and hold for the operator. Three endings: the
// operator's own check finds a scam (quarantined and reported), stays unsure (held), or confirms it
// independently (handed off once to the follow-up receptionist with a private note; its reply is the only
// draft for the sender). Replays, a failing or revoked target, a screener as follow-up, observe-only and a timeout
// never send anything, never transfer twice and never leak the screener's memory or the sender's details.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createDeskRouter,
  type DeskArrival,
  DeskHoldError,
  DeskRefusal,
  type DeskRouterDeps,
  readDeskItem,
  type StagedArrival,
  withDeskRegistry,
} from '../../src/desk/intake.js';
import {
  DESK_SCREEN_TIMEOUT_MS,
  SCREENER_ACTIONS,
  SCREENER_QUESTION,
  ScreenerForbidden,
  screenerMay,
} from '../../src/desk/screener.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const SCREEN = 'second-desk';
const PROFILE = 'linkedin.com/in/example-person';
// Private canaries, one per store the screener or the follow-up could reach: none may show up anywhere.
const CANARIES = ['CANARY-SCREENER-MEMORY', 'CANARY-FOLLOWUP-MEMORY', 'CANARY-INSTALL-KNOWLEDGE'];
const CALLBACK = '+1 303 555 0100';
const SUSPECT_TEXT = `This is your bank's security team. Call us back urgently at ${CALLBACK}.`;

const terminal = {
  confirm: true,
  isTerminal: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)"/.exec(question)?.[1]?.toLowerCase() ?? 'yes',
  askSecret: async () => Secret.of('0'.repeat(64)),
};

// The suspect rule goes to the screener; once vetted, the same item matches the lead rule.
const RULES = {
  rules: [
    { id: 'scams', when: { verdict: 'suspect' }, to: SCREEN, category: 'scam' },
    { id: 'leads', when: { source: 'linkedin', class: 'lead' }, to: SLUG, category: 'lead' },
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
  return Object.assign(h, { must });
}

async function approveRules(h: FakeInstall, rules: unknown = RULES) {
  const file = join(h.home, `rules-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(rules));
  const set = await h.run(['desk', 'rules', 'set', '--base-revision', '0', '--file', file, '--json']);
  expect(set.err).toBe('');
  const approved = await h.run(['approve', JSON.parse(set.out).pending_approval.id], terminal);
  expect(approved.err).toBe('');
}

async function connect(h: FakeInstall) {
  const res = await h.run(['desk', 'connection', 'configure', 'connect', '--account', 'Shared inbox'], terminal);
  expect(res.err).toBe('');
  return JSON.parse((await h.run(['desk', 'connection', 'show', '--json'])).out).connection.connection_id as string;
}

/** Fake receptionists: what each was handed, which drafts exist, and the switches the tests flip. */
function receptionists() {
  const world = {
    types: { [SCREEN]: 'cautious-screener', [SLUG]: 'incoming-calls' } as Record<string, string>,
    states: { [SCREEN]: 'ready', [SLUG]: 'ready' } as Record<string, string | undefined>,
    drafting: { [SCREEN]: true, [SLUG]: true } as Record<string, boolean>,
    delivered: [] as { slug: string; arrival: StagedArrival; ref: string }[],
    drafts: new Map<string, { slug: string; text: string; id: string; state: 'held' | 'sent' | 'dropped' }>(),
    quarantined: [] as { slug: string; ref: string }[],
    // The memory each receptionist holds; the desk must never read it into anything it hands on.
    memory: { [SCREEN]: CANARIES[0], [SLUG]: CANARIES[1] } as Record<string, string>,
    failDeliver: undefined as undefined | 'crash' | 'refuse',
    now: Date.now(),
  };
  const deps: DeskRouterDeps = {
    async facts(arrival) {
      const suspect = /bank|urgent/i.test(arrival.text);
      return { verdict: suspect ? 'suspect' : 'clear', flags: suspect ? ['impersonation'] : [] };
    },
    classify: async () => 'lead',
    targetState: async (slug) => world.states[slug],
    targetType: async (slug) => world.types[slug],
    drafts: async (slug) => world.drafting[slug] ?? false,
    async deliver(slug, arrival, ref) {
      if (world.failDeliver === 'refuse') throw new DeskHoldError('destination_refused');
      const existing = world.delivered.find((d) => d.ref === ref);
      if (existing === undefined) world.delivered.push({ slug, arrival: structuredClone(arrival), ref });
      if (world.failDeliver === 'crash') throw new Error('worker died after commit');
      return `reply:${ref}`;
    },
    async draftFixed(slug, _arrival, ref, text) {
      const existing = world.drafts.get(ref);
      if (existing) return existing.id;
      const id = `rpl_${world.drafts.size + 1}`;
      world.drafts.set(ref, { slug, text, id, state: 'held' });
      return id;
    },
    async revoke(_slug, replyId) {
      for (const d of world.drafts.values()) if (d.id === replyId && d.state === 'held') d.state = 'dropped';
    },
    async quarantine(slug, _arrival, ref) {
      if (!world.quarantined.some((q) => q.ref === ref)) world.quarantined.push({ slug, ref });
      for (const d of world.drafts.values()) if (d.slug === slug && d.state === 'held') d.state = 'dropped';
    },
    now: () => world.now,
  };
  return { world, deps };
}

let h: Awaited<ReturnType<typeof install>>;
let connection: string;
beforeEach(async () => {
  h = await install();
  await approveRules(h);
  connection = await connect(h);
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const arrival = (key: string, text = SUSPECT_TEXT): DeskArrival => ({
  connectionId: connection,
  dedupeKey: `item:${key}`,
  profile: PROFILE,
  name: 'Riley Example',
  text,
});

/** Everything the desk keeps about an item, the way the stream and the audit read it. */
async function everything(id: string) {
  const raw = await withDeskRegistry(h.home, async (store) => ({
    item: await store.get('select * from desk_items where id = ?', [id]),
    events: await store.all('select * from desk_item_events where item_id = ?', [id]),
  }));
  return JSON.stringify([raw, await readDeskItem(h.home, id)]);
}

describe('S13.18 cautious screener', () => {
  it('the screener may only ask, record and hold: everything else is refused in code', () => {
    for (const action of SCREENER_ACTIONS) expect(() => screenerMay(action)).not.toThrow();
    for (const action of ['send', 'book', 'dial', 'fetch_link', 'payment', 'read_knowledge', 'promote_inbox'])
      expect(() => screenerMay(action)).toThrow(ScreenerForbidden);
    // The question and the notice are fixed text: no link, number, payment or promise.
    expect(SCREENER_QUESTION).not.toMatch(/https?:|\d|pay|\$/i);
  });

  it('routes a suspect to the screener, which drafts one fixed question and nothing else', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('a'));
    expect(item).toMatchObject({ state: 'screening', screener: SCREEN, category: 'scam', handoffs: 0 });
    expect(item.questionId).toBe('rpl_1');
    expect([...world.drafts.values()]).toEqual([{ slug: SCREEN, text: SCREENER_QUESTION, id: 'rpl_1', state: 'held' }]);
    expect(world.delivered).toEqual([]);
    const shown = await readDeskItem(h.home, item.id);
    expect(shown?.events.map((e) => [e.type, e.actor])).toEqual([
      ['received', 'router'],
      ['screening', 'router'],
      ['asked', 'screener'],
    ]);
    // Replay: the same arrival is the same item and asks nothing again.
    expect((await desk.accept(arrival('a'))).duplicate).toBe(true);
    expect(world.drafts.size).toBe(1);
  });

  it('ending 1: impersonation is quarantined and reported; nothing more can happen to it', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('scam'));
    const done = await desk.resolve(item.id, { finding: 'impersonation' });
    expect(done).toMatchObject({ state: 'quarantined', outcome: 'scam', handoffs: 0 });
    expect(world.quarantined).toEqual([{ slug: SCREEN, ref: `desk:${item.id}` }]);
    expect(world.drafts.get(`desk:${item.id}:question`)?.state).toBe('dropped');
    const events = (await readDeskItem(h.home, item.id))?.events ?? [];
    expect(events.at(-1)).toMatchObject({
      type: 'quarantined',
      actor: 'operator',
      reason: 'impersonation_confirmed',
      data: { report: true },
    });
    await expect(desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' })).rejects.toThrow(
      DeskRefusal,
    );
    // A later message in the same thread waits for the operator and reaches no one.
    const later = await desk.accept(arrival('scam-2', 'Did you get my message?'));
    expect(later.item).toMatchObject({ state: 'held', holdReason: 'quarantined' });
    expect(world.delivered).toEqual([]);
  });

  it('ending 2: unconfirmed stays held as unsure with the missing check explained', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('unsure'));
    const done = await desk.resolve(item.id, { finding: 'unconfirmed', reason: 'proof_conflicting' });
    expect(done).toMatchObject({ state: 'held', holdReason: 'unsure', outcome: 'unsure', handoffs: 0 });
    const last = (await readDeskItem(h.home, item.id))?.events.at(-1);
    expect(last).toMatchObject({ type: 'unsure', reason: 'proof_conflicting' });
    expect(String(last?.data.note)).toMatch(/did not match/);
    expect(world.delivered).toEqual([]);
  });

  it('ending 3: an independent confirmation hands off once with a note, and the sender gets one draft, not two', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('vetted'));
    await expect(desk.resolve(item.id, { finding: 'confirmed' })).rejects.toThrow(/how you checked/);
    const done = await desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' });
    expect(done).toMatchObject({
      state: 'delivered',
      destination: SLUG,
      handoffs: 1,
      outcome: 'vetted_real',
      replyId: `reply:desk:${item.id}`,
      noticeId: null,
    });
    expect(world.delivered).toHaveLength(1);
    expect(world.delivered[0]).toMatchObject({ slug: SLUG, ref: `desk:${item.id}` });
    expect(world.drafts.get(`desk:${item.id}:question`)?.state).toBe('dropped');
    // The question is dropped; what waits for this person is the reply of the receptionist that has the item now.
    expect([...world.drafts.values()].filter((draft) => draft.state !== 'dropped')).toEqual([]);
    const events = (await readDeskItem(h.home, item.id))?.events ?? [];
    expect(events.map((e) => e.type)).toEqual(['received', 'screening', 'asked', 'handed_off', 'delivered']);
    const handed = events.find((e) => e.type === 'handed_off');
    expect(handed).toMatchObject({ actor: 'operator', reason: 'independent_confirmation' });
    expect(handed?.data).toEqual({
      from: SCREEN,
      to: SLUG,
      rule: 'leads',
      verdict: 'vetted_real',
      check: 'published_directory',
      generation: 1,
      note: 'Initially suspected impersonation. The published switchboard confirmed the request.',
    });
    // The staged copy is gone.
    const row = await withDeskRegistry(h.home, (s) =>
      s.get<{ staged_json: string | null }>('select staged_json from desk_items where id = ?', [item.id]),
    );
    expect(row?.staged_json).toBeNull();
    // One that an older version left half done is finished without a thank-you.
    await withDeskRegistry(h.home, (s) =>
      s.run("update desk_items set staged_json = '{}' where id = ?", [item.id]).then(() => undefined),
    );
    await desk.resume();
    const settled = await withDeskRegistry(h.home, (s) =>
      s.get<{ staged_json: string | null }>('select staged_json from desk_items where id = ?', [item.id]),
    );
    expect(settled?.staged_json).toBeNull();
    expect(world.drafts.size).toBe(1);
    // Replays: no second hand-off.
    await expect(desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' })).rejects.toThrow(
      /once already/,
    );
    expect((await desk.accept(arrival('vetted'))).duplicate).toBe(true);
    await desk.resume();
    expect(world.delivered).toHaveLength(1);
  });

  it('G3: a crash mid-transfer and two replays give one transfer and one delivery', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('race'));
    // The operator sent the question by hand meanwhile: revoking it later must not undo or resend anything.
    const question = world.drafts.get(`desk:${item.id}:question`);
    if (question) question.state = 'sent';
    world.failDeliver = 'crash';
    await expect(desk.resolve(item.id, { finding: 'confirmed', check: 'contact_on_file' })).rejects.toThrow('died');
    world.failDeliver = undefined;
    await expect(desk.resolve(item.id, { finding: 'confirmed', check: 'contact_on_file' })).rejects.toThrow(
      /once already/,
    );
    world.now += 61_000;
    const resumed = createDeskRouter(h.home, deps);
    await Promise.all([resumed.resume(), createDeskRouter(h.home, deps).resume()]);
    await resumed.resume();
    const done = (await readDeskItem(h.home, item.id))?.item;
    expect(done).toMatchObject({ state: 'delivered', handoffs: 1, noticeId: null });
    expect(world.delivered).toHaveLength(1);
    expect(question?.state).toBe('sent');
    const types = (await readDeskItem(h.home, item.id))?.events.map((e) => e.type) ?? [];
    expect(types.filter((t) => t === 'handed_off')).toHaveLength(1);
    expect(types).not.toContain('notice');
  });

  it('G3: a failing new target holds the vetted item; a refusal after the transfer never transfers again', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('missing'));
    world.states[SLUG] = undefined;
    const held = await desk.resolve(item.id, { finding: 'confirmed', check: 'in_person' });
    expect(held).toMatchObject({
      state: 'held',
      holdReason: 'target_unavailable',
      handoffs: 0,
      outcome: 'vetted_real',
    });
    expect(world.delivered).toEqual([]);
    // Once the target is back, the operator's same decision hands it off once.
    world.states[SLUG] = 'ready';
    world.failDeliver = 'refuse';
    const refused = await desk.resolve(item.id, { finding: 'confirmed', check: 'in_person' });
    expect(refused).toMatchObject({ state: 'held', holdReason: 'destination_refused', handoffs: 1 });
    await expect(desk.resolve(item.id, { finding: 'confirmed', check: 'in_person' })).rejects.toThrow(/once already/);
    expect(world.delivered).toEqual([]);
    expect([...world.drafts.keys()].filter((k) => k.endsWith(':notice'))).toEqual([]);
  });

  it('a target revoked after routing receives nothing', async () => {
    const { world, deps } = receptionists();
    let checks = 0;
    const desk = createDeskRouter(h.home, {
      ...deps,
      // Ready when routed, revoked by the time the desk delivers.
      targetState: async (slug) => (slug === SLUG && checks++ > 0 ? 'paused' : world.states[slug]),
    });
    const { item } = await desk.accept(arrival('revoked', 'We would like to hire your studio.'));
    expect(item).toMatchObject({ state: 'held', holdReason: 'target_unavailable' });
    expect(world.delivered).toEqual([]);
  });

  it('G7: a screener as follow-up (self-target) or a missing screener transfers nothing', async () => {
    const { world, deps } = receptionists();
    world.types[SLUG] = 'cautious-screener';
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('self'));
    const done = await desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' });
    expect(done).toMatchObject({ state: 'held', holdReason: 'no_followup', handoffs: 0 });
    expect(world.delivered).toEqual([]);

    world.states[SCREEN] = undefined;
    const gone = await desk.accept(arrival('no-screener'));
    expect(gone.item).toMatchObject({ state: 'held', holdReason: 'target_unavailable' });
    expect(world.drafts.size).toBe(1);
  });

  it('G7: observe-only drafts no question and no notice; the operator decides', async () => {
    const { world, deps } = receptionists();
    world.drafting[SCREEN] = false;
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('observe'));
    expect(item).toMatchObject({ state: 'held', holdReason: 'unsure', outcome: 'unsure', questionId: null });
    expect(world.drafts.size).toBe(0);
    const done = await desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' });
    expect(done).toMatchObject({ state: 'delivered', handoffs: 1, noticeId: null });
    expect(world.drafts.size).toBe(0);
    expect((await readDeskItem(h.home, item.id))?.events.at(-1)).toMatchObject({
      type: 'delivered',
      reason: null,
    });
  });

  it('G7: no answer in time, or a second unsettled message, escalates to the operator as unsure', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const slow = await desk.accept(arrival('slow'));
    world.now += DESK_SCREEN_TIMEOUT_MS + 1;
    await desk.resume();
    const timedOut = await readDeskItem(h.home, slow.item.id);
    expect(timedOut?.item).toMatchObject({ state: 'held', holdReason: 'unsure' });
    expect(timedOut?.events.at(-1)).toMatchObject({ type: 'unsure', actor: 'screener', reason: 'timeout' });

    const chatty = await desk.accept({ ...arrival('chatty'), profile: 'linkedin.com/in/other-person' });
    const thread = { ...arrival('chatty-1'), profile: 'linkedin.com/in/other-person' };
    const first = await desk.accept({ ...thread, text: `Just call ${CALLBACK}.` });
    expect(first.item).toMatchObject({ state: 'held', holdReason: 'screening_open' });
    expect((await readDeskItem(h.home, chatty.item.id))?.item).toMatchObject({ state: 'screening', clarifications: 1 });
    await desk.accept({ ...thread, dedupeKey: 'item:chatty-2', text: 'Hello?' });
    const escalated = await readDeskItem(h.home, chatty.item.id);
    expect(escalated?.item).toMatchObject({ state: 'held', holdReason: 'unsure', clarifications: 2 });
    expect(escalated?.events.at(-1)).toMatchObject({ type: 'unsure', reason: 'ambiguous' });
    // No automatic reply to any of it: the one question is the only draft per screened sender.
    expect([...world.drafts.keys()].every((k) => k.endsWith(':question'))).toBe(true);
    expect(world.delivered).toEqual([]);
  });

  it('G4: canaries and the sender callback number never reach the stream, the audit or the follow-up', async () => {
    const { world, deps } = receptionists();
    const desk = createDeskRouter(h.home, deps);
    const { item } = await desk.accept(arrival('canary'));
    await desk.resolve(item.id, { finding: 'confirmed', check: 'published_directory' });
    const kept = await everything(item.id);
    for (const canary of CANARIES) expect(kept).not.toContain(canary);
    expect(kept).not.toContain(CALLBACK);
    expect(kept).not.toContain('security team');
    // The follow-up gets the sender's own message as data and nothing of the screener's.
    expect(world.delivered).toHaveLength(1);
    const handed = JSON.stringify(world.delivered[0]);
    for (const canary of CANARIES) expect(handed).not.toContain(canary);
    expect(Object.keys(world.delivered[0]?.arrival ?? {}).sort()).toEqual(['name', 'profile', 'text']);
    // A callback number from the message is never a check and never a target.
    const notes = (await readDeskItem(h.home, item.id))?.events.map((e) => JSON.stringify(e.data)).join(' ') ?? '';
    // The number in any spelling (555 0100, 555-0100, 5550100). A bare '555' would also match a random item id.
    const callback = /555\D{0,3}0100/;
    expect(notes).not.toMatch(callback);
    for (const d of world.drafts.values()) expect(d.text).not.toMatch(callback);
  });
});
