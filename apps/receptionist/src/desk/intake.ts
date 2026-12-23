// Shared LinkedIn intake through the install desk (S13.17, PANT-3240, D103): one enrolled connection,
// every arrival routed exactly once by the approved ordered rules, and its history kept in the registry.
//
//   admit     one transaction: the connection must be active and a rule revision approved; the item is
//             deduplicated by connection and stable item id (or paste submission id) and stored with the
//             active revision before anything is acknowledged. A repeat returns the first item.
//   route     facts come from code (sender flags, preliminary verdict); the level id is always unknown here;
//             the model gives one class or `unknown`. First matching rule of the recorded revision wins.
//   hold      a suspect item, a destination that is not ready, or a thread an earlier item gave to another
//             receptionist keeps the proposed assignment and waits for the operator; nothing is drafted.
//   deliver   the destination drafts a held reply under the item's own reference, so a retry after a crash
//             finds the reply it already wrote instead of writing a second. Delivery stays manual: the
//             assignment never sends anything.
//
//   screen    an item the desk suspects goes only to a `cautious-screener` receptionist of this install, which
//             drafts one fixed neutral question; any other destination holds it for the operator. Only the
//             operator's independent check ends the screening (S13.18, PANT-3241, desk/screener.ts): scam is
//             quarantined, unsure is held, vetted real is handed off once to the follow-up receptionist the
//             approved rules give for a clear item, and the sender's thank-you is drafted after that one has it.
//
// A worker claims an item with a short lease, so two arrivals of one item cannot both deliver it and an item
// whose worker died is picked up again once its lease runs out. Events hold ids, enums and fixed reason codes
// only, never the sender's text.
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import {
  type DESK_CATEGORIES,
  type DeskClass,
  type DeskFacts,
  type DeskRules,
  deskRulesSchema,
  matchDeskRule,
} from './rules.js';
import {
  DESK_SCREEN_CLARIFICATIONS,
  DESK_SCREEN_TIMEOUT_MS,
  type DeskIndependentCheck,
  type DeskScreenFinding,
  type DeskUnsureReason,
  SCAM_NOTE,
  SCREENER_QUESTION,
  SCREENER_SENDER_NOTICE,
  SCREENER_TYPE,
  screenerMay,
  unsureNote,
  vettedNote,
} from './screener.js';

export const DESK_ITEM_STATES = ['received', 'assigned', 'screening', 'delivered', 'held', 'quarantined'] as const;
export type DeskItemState = (typeof DESK_ITEM_STATES)[number];

/** Why an item waits for the operator. Fixed codes; the operator's surfaces explain each. */
export const DESK_HOLD_REASONS = [
  'suspect',
  'target_unavailable',
  'thread_owner_conflict',
  'destination_refused',
  // S13.18: the screener could not settle it; a thread already in screening or quarantined; no safe follow-up.
  'unsure',
  'screening_open',
  'quarantined',
  'no_followup',
] as const;
export type DeskHoldReason = (typeof DESK_HOLD_REASONS)[number];

export const DESK_EVENT_TYPES = [
  'received',
  'duplicate',
  'assigned',
  'held',
  'delivered',
  'retry',
  'screening',
  'asked',
  'clarification',
  'unsure',
  'quarantined',
  'handed_off',
  'notice',
] as const;
export type DeskEventType = (typeof DESK_EVENT_TYPES)[number];
export type DeskActor = 'router' | 'screener' | 'operator';

/** How long a worker owns an item it claimed. A crashed worker's claim runs out after this. */
export const DESK_LEASE_MS = 60_000;

/** One arrival as the desk stages it until the destination has it. */
export interface StagedArrival {
  profile: string;
  name: string;
  text: string;
}

export interface DeskArrival extends StagedArrival {
  connectionId: string;
  /** `item:<provider id>` for a signed arrival, `paste:<submission id>` for a manual paste. */
  dedupeKey: string;
}

export interface DeskItem {
  id: string;
  connectionId: string;
  generation: number;
  source: 'linkedin';
  revision: number;
  state: DeskItemState;
  rule: string | null;
  destination: string | null;
  category: (typeof DESK_CATEGORIES)[number] | null;
  class: DeskClass | 'unknown' | null;
  verdict: 'clear' | 'suspect' | null;
  senderFlags: string[];
  holdReason: DeskHoldReason | null;
  replyId: string | null;
  /** The screener that took a suspected item, or null. */
  screener: string | null;
  /** Hand-offs from the screener so far: at most one. */
  handoffs: number;
  clarifications: number;
  outcome: 'scam' | 'unsure' | 'vetted_real' | null;
  /** The screener's drafted question and the sender's thank-you after a hand-off. */
  questionId: string | null;
  noticeId: string | null;
  receivedAt: string;
  updatedAt: string;
}

export interface DeskEvent {
  seq: number;
  type: DeskEventType;
  actor: DeskActor;
  reason: string | null;
  data: Record<string, unknown>;
  at: string;
}

export interface DeskConnection {
  connectionId: string;
  provider: 'linkedin';
  account: string;
  generation: number;
  state: 'active' | 'drained';
  createdAt: string;
  updatedAt: string;
}

/** The destination refused the item for a reason the operator must look at (takeover, quarantine). */
export class DeskHoldError extends Error {
  constructor(readonly reason: DeskHoldReason) {
    super(reason);
    this.name = 'DeskHoldError';
  }
}

/** Why an arrival was not admitted: a fixed sentence the caller may show. */
export class DeskRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeskRefusal';
  }
}

export interface DeskRouterDeps {
  /** Sender flags and the preliminary verdict, from the item's own evidence, in code. */
  facts(arrival: StagedArrival): Promise<{ verdict: 'clear' | 'suspect'; flags: string[] }>;
  /** One class from the bounded text, or `unknown`. */
  classify(text: string): Promise<DeskClass | 'unknown'>;
  /** The state of a receptionist of this install, or undefined. */
  targetState(slug: string): Promise<string | undefined>;
  /**
   * Hands the item to its destination, which holds a reply for manual sending under `ref`. Must be
   * idempotent by `ref`: when a reply under it exists already, return that one. Returns the reply id.
   * Throws DeskHoldError when the destination refuses for a reason the operator must decide.
   */
  deliver(slug: string, arrival: StagedArrival, ref: string): Promise<string>;
  /** The settings type of a receptionist of this install, or undefined. */
  targetType(slug: string): Promise<string | undefined>;
  /**
   * Files a fixed-text draft in the screener's own store for manual sending under `ref`; idempotent by `ref`.
   * Returns the reply id. This is the only way the screener writes anything.
   */
  draftFixed(slug: string, arrival: StagedArrival, ref: string, text: string): Promise<string>;
  /** Whether a receptionist drafts replies at all; false while it only observes (D88). */
  drafts(slug: string): Promise<boolean>;
  /** Drops a held draft of the screener so it can no longer be sent. Nothing when it is gone already. */
  revoke(slug: string, replyId: string): Promise<void>;
  /** Quarantines the sender's thread in the screener's store and drops its drafts. Idempotent. */
  quarantine(slug: string, arrival: StagedArrival, ref: string): Promise<void>;
  now?: () => number;
}

export interface DeskResult {
  item: DeskItem;
  /** This arrival was seen before; nothing new was routed. */
  duplicate: boolean;
}

export async function withDeskRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------------------------------------
// Connections

interface ConnectionRow {
  connection_id: string;
  provider: 'linkedin';
  account: string;
  generation: number;
  state: 'active' | 'drained';
  created_at: number;
  updated_at: number;
}

const toConnection = (row: ConnectionRow): DeskConnection => ({
  connectionId: row.connection_id,
  provider: row.provider,
  account: row.account,
  generation: Number(row.generation),
  state: row.state,
  createdAt: new Date(Number(row.created_at)).toISOString(),
  updatedAt: new Date(Number(row.updated_at)).toISOString(),
});

async function activeConnectionIn(store: Store, provider: 'linkedin'): Promise<DeskConnection | undefined> {
  const row = await store.get<ConnectionRow>("select * from desk_connections where provider = ? and state = 'active'", [
    provider,
  ]);
  return row === undefined ? undefined : toConnection(row);
}

/** The install's active LinkedIn desk connection, or undefined. */
export function activeDeskConnection(home: HomePath): Promise<DeskConnection | undefined> {
  return withDeskRegistry(home, (store) => activeConnectionIn(store, 'linkedin'));
}

/**
 * Enrolls the install's one LinkedIn connection: a new connection id under the next generation. Refused
 * while one is active, so the same account is never registered twice; rotate by disconnecting first.
 */
export function enrollDeskConnection(
  home: HomePath,
  account: string,
  now: () => number = () => Date.now(),
): Promise<DeskConnection> {
  return withDeskRegistry(home, async (store) => {
    try {
      return await store.transaction(async (tx) => {
        if ((await activeConnectionIn(tx, 'linkedin')) !== undefined) {
          throw new DeskRefusal('A LinkedIn desk connection is enrolled already. Disconnect it first.');
        }
        const last = await tx.get<{ g: number | null }>(
          "select max(generation) as g from desk_connections where provider = 'linkedin'",
        );
        const generation = Number(last?.g ?? 0) + 1;
        const at = now();
        const id = `dc_${randomUUID().replaceAll('-', '')}`;
        await tx.run(
          "insert into desk_connections (connection_id, provider, account, generation, state, created_at, updated_at) values (?, 'linkedin', ?, ?, 'active', ?, ?)",
          [id, account, generation, at, at],
        );
        const row = await tx.get<ConnectionRow>('select * from desk_connections where connection_id = ?', [id]);
        return toConnection(row as ConnectionRow);
      });
    } catch (error) {
      if (!(error instanceof DeskRefusal) && /UNIQUE/i.test(String(error))) {
        throw new DeskRefusal('A LinkedIn desk connection is enrolled already. Disconnect it first.');
      }
      throw error;
    }
  });
}

/** Drains the active LinkedIn connection: it admits nothing more; its items and decisions stay. */
export function drainDeskConnection(
  home: HomePath,
  now: () => number = () => Date.now(),
): Promise<DeskConnection | undefined> {
  return withDeskRegistry(home, async (store) => {
    const active = await activeConnectionIn(store, 'linkedin');
    if (active === undefined) return undefined;
    await store.run("update desk_connections set state = 'drained', updated_at = ? where connection_id = ?", [
      now(),
      active.connectionId,
    ]);
    return { ...active, state: 'drained' as const };
  });
}

// ---------------------------------------------------------------------------------------------------------
// Items

interface ItemRow {
  id: string;
  connection_id: string;
  generation: number;
  dedupe_key: string;
  source: 'linkedin';
  thread_key: string;
  revision: number;
  state: DeskItemState;
  rule: string | null;
  destination: string | null;
  category: DeskItem['category'];
  class: DeskItem['class'];
  verdict: DeskItem['verdict'];
  sender_flags_json: string;
  hold_reason: DeskHoldReason | null;
  reply_id: string | null;
  staged_json: string | null;
  lease_until: number | null;
  screener: string | null;
  handoffs: number;
  clarifications: number;
  outcome: DeskItem['outcome'];
  question_id: string | null;
  notice_id: string | null;
  asked_at: number | null;
  received_at: number;
  updated_at: number;
}

const toItem = (row: ItemRow): DeskItem => ({
  id: row.id,
  connectionId: row.connection_id,
  generation: Number(row.generation),
  source: row.source,
  revision: Number(row.revision),
  state: row.state,
  rule: row.rule,
  destination: row.destination,
  category: row.category,
  class: row.class,
  verdict: row.verdict,
  senderFlags: JSON.parse(row.sender_flags_json) as string[],
  holdReason: row.hold_reason,
  replyId: row.reply_id,
  screener: row.screener,
  handoffs: Number(row.handoffs),
  clarifications: Number(row.clarifications),
  outcome: row.outcome,
  questionId: row.question_id,
  noticeId: row.notice_id,
  receivedAt: new Date(Number(row.received_at)).toISOString(),
  updatedAt: new Date(Number(row.updated_at)).toISOString(),
});

async function itemRow(store: Store, id: string): Promise<ItemRow | undefined> {
  return store.get<ItemRow>('select * from desk_items where id = ?', [id]);
}

async function addEvent(
  store: Store,
  itemId: string,
  type: DeskEventType,
  at: number,
  data: Record<string, unknown> = {},
  reason: string | null = null,
  actor: DeskActor = 'router',
): Promise<void> {
  await store.run(
    'insert into desk_item_events (item_id, type, actor, reason, data_json, at) values (?, ?, ?, ?, ?, ?)',
    [itemId, type, actor, reason, JSON.stringify(data), at],
  );
}

/** One item and its history, oldest event first. */
export function readDeskItem(home: HomePath, id: string): Promise<{ item: DeskItem; events: DeskEvent[] } | undefined> {
  return withDeskRegistry(home, async (store) => {
    const row = await itemRow(store, id);
    if (row === undefined) return undefined;
    const events = await store.all<{
      seq: number;
      type: DeskEventType;
      actor: DeskActor;
      reason: string | null;
      data_json: string;
      at: number;
    }>('select seq, type, actor, reason, data_json, at from desk_item_events where item_id = ? order by seq', [id]);
    return {
      item: toItem(row),
      events: events.map((e) => ({
        seq: Number(e.seq),
        type: e.type,
        actor: e.actor,
        reason: e.reason,
        data: JSON.parse(e.data_json) as Record<string, unknown>,
        at: new Date(Number(e.at)).toISOString(),
      })),
    };
  });
}

/** Groups items of one sender on one connection; a hash, so the sender's address is not a key. */
export function deskThreadKey(connectionId: string, profile: string): string {
  return createHash('sha256')
    .update(JSON.stringify([connectionId, profile]))
    .digest('hex');
}

async function rulesAt(store: Store, revision: number): Promise<DeskRules | undefined> {
  const row = await store.get<{ rules_json: string }>('select rules_json from desk_rule_revisions where revision = ?', [
    revision,
  ]);
  return row === undefined ? undefined : deskRulesSchema.parse(JSON.parse(row.rules_json));
}

/** Work left on an item: routing, delivery, the screener's question, the sender's notice after a hand-off. */
const UNFINISHED = `(state in ('received', 'assigned')
  or (state = 'screening' and question_id is null)
  or (state = 'delivered' and handoffs = 1 and notice_id is null and staged_json is not null))`;

/** Claims an unfinished item for this worker; false when it is finished or another worker holds it. */
async function claim(store: Store, id: string, at: number): Promise<boolean> {
  const result = await store.run(
    `update desk_items set lease_until = ? where id = ? and ${UNFINISHED} and (lease_until is null or lease_until <= ?)`,
    [at + DESK_LEASE_MS, id, at],
  );
  return result.changes === 1;
}

/** What the operator found when they checked a screened item themselves (S13.18). */
export interface DeskScreenResolution {
  finding: DeskScreenFinding;
  /** For `confirmed`: how the operator checked, independently of anything the item says. */
  check?: DeskIndependentCheck;
  /** For `unconfirmed`: what is missing. */
  reason?: DeskUnsureReason;
}

export function createDeskRouter(home: HomePath, deps: DeskRouterDeps) {
  const now = deps.now ?? (() => Date.now());

  /** Admits one arrival, then routes it unless it was seen before. */
  async function accept(arrival: DeskArrival): Promise<DeskResult> {
    const admitted = await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const connection = await tx.get<ConnectionRow>(
          "select * from desk_connections where connection_id = ? and state = 'active'",
          [arrival.connectionId],
        );
        if (connection === undefined) throw new DeskRefusal('No active desk connection with that id.');
        const existing = await tx.get<ItemRow>('select * from desk_items where connection_id = ? and dedupe_key = ?', [
          arrival.connectionId,
          arrival.dedupeKey,
        ]);
        const at = now();
        if (existing !== undefined) {
          await addEvent(tx, existing.id, 'duplicate', at);
          return { id: existing.id, duplicate: true };
        }
        const latest = await tx.get<{ revision: number; rules_json: string }>(
          'select revision, rules_json from desk_rule_revisions order by revision desc limit 1',
        );
        if (latest === undefined) throw new DeskRefusal('No desk rules are approved yet, so nothing can be routed.');
        const id = `di_${randomUUID().replaceAll('-', '')}`;
        const staged: StagedArrival = { profile: arrival.profile, name: arrival.name, text: arrival.text };
        await tx.run(
          `insert into desk_items (id, connection_id, generation, dedupe_key, source, thread_key, revision, state,
             staged_json, received_at, updated_at) values (?, ?, ?, ?, 'linkedin', ?, ?, 'received', ?, ?, ?)`,
          [
            id,
            arrival.connectionId,
            Number(connection.generation),
            arrival.dedupeKey,
            deskThreadKey(arrival.connectionId, arrival.profile),
            Number(latest.revision),
            JSON.stringify(staged),
            at,
            at,
          ],
        );
        await addEvent(tx, id, 'received', at, {
          connection: arrival.connectionId,
          generation: Number(connection.generation),
          revision: Number(latest.revision),
        });
        return { id, duplicate: false };
      }),
    );
    const item = await advance(admitted.id);
    return { item, duplicate: admitted.duplicate };
  }

  /**
   * Moves one item as far as it can go: routes a received item, delivers an assigned one. Returns the item
   * as stored afterwards. An item another worker holds is returned as it is.
   */
  async function advance(id: string): Promise<DeskItem> {
    const claimed = await withDeskRegistry(home, (store) => claim(store, id, now()));
    try {
      if (claimed) {
        await route(id);
        await ask(id);
        await deliver(id);
        await notice(id);
      }
    } finally {
      if (claimed) {
        await withDeskRegistry(home, (store) =>
          store.run('update desk_items set lease_until = null where id = ?', [id]),
        );
      }
    }
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    return toItem(row as ItemRow);
  }

  async function route(id: string): Promise<void> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (row === undefined || row.state !== 'received' || row.staged_json === null) return;
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    const rules = await withDeskRegistry(home, (store) => rulesAt(store, Number(row.revision)));
    if (rules === undefined) throw new Error(`desk rules revision ${row.revision} is missing`);
    const evidence = await deps.facts(staged);
    const cls = await deps.classify(staged.text);
    const facts: DeskFacts = {
      source: 'linkedin',
      senderFlags: evidence.flags,
      verdict: evidence.verdict,
      // Only independently verified install routing metadata could give a level; a pasted or signed
      // LinkedIn message carries none, so whatever the text claims, the level is unknown.
      levelId: 'unknown',
      class: cls,
    };
    const match = matchDeskRule(rules, facts);
    const thread = await withDeskRegistry(home, (store) =>
      store.all<{ id: string; state: DeskItemState; destination: string | null; hold_reason: string | null }>(
        `select id, state, destination, hold_reason from desk_items where connection_id = ? and thread_key = ?
           and id != ? order by received_at`,
        [row.connection_id, row.thread_key, id],
      ),
    );
    // A later message of a thread under screening is the sender's clarification; it gets no route of its own.
    const open = thread.find(
      (t) =>
        t.state === 'screening' || (t.state === 'held' && (t.hold_reason === 'unsure' || t.hold_reason === 'suspect')),
    );
    let hold: DeskHoldReason | undefined;
    let screening = false;
    if (thread.some((t) => t.state === 'quarantined')) hold = 'quarantined';
    else if (open !== undefined) hold = 'screening_open';
    else {
      const ready = (await deps.targetState(match.to)) === 'ready';
      // Suspected fraud goes only to a screener; a screener takes everything through screening, never a model.
      if ((await deps.targetType(match.to)) === SCREENER_TYPE) {
        if (ready) screening = true;
        else hold = 'target_unavailable';
      } else if (evidence.verdict === 'suspect') hold = 'suspect';
      else if (!ready) hold = 'target_unavailable';
      else {
        const earlier = thread.find(
          (t) => (t.state === 'assigned' || t.state === 'delivered') && t.destination !== null,
        );
        if (earlier !== undefined && earlier.destination !== match.to) hold = 'thread_owner_conflict';
      }
    }
    const category = evidence.verdict === 'suspect' ? 'scam' : match.category;
    const state: DeskItemState = hold !== undefined ? 'held' : screening ? 'screening' : 'assigned';
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        const changed = await tx.run(
          `update desk_items set state = ?, rule = ?, destination = ?, category = ?, class = ?, verdict = ?,
             sender_flags_json = ?, hold_reason = ?, screener = ?, updated_at = ? where id = ? and state = 'received'`,
          [
            state,
            match.rule,
            match.to,
            category,
            cls,
            evidence.verdict,
            JSON.stringify(evidence.flags),
            hold ?? null,
            screening ? match.to : null,
            at,
            id,
          ],
        );
        if (changed.changes !== 1) return;
        const data = {
          rule: match.rule,
          to: match.to,
          category,
          class: cls,
          verdict: evidence.verdict,
          revision: Number(row.revision),
        };
        await addEvent(tx, id, state === 'assigned' ? 'assigned' : state, at, data, hold ?? null);
        if (open?.state === 'screening') await clarify(tx, open.id, id, at);
      }),
    );
  }

  /** Records a clarification on a screening item; past the allowance the screener escalates it as unsure. */
  async function clarify(tx: Store, screeningId: string, fromItem: string, at: number): Promise<void> {
    screenerMay('record_clarification');
    const changed = await tx.run(
      "update desk_items set clarifications = clarifications + 1, updated_at = ? where id = ? and state = 'screening'",
      [at, screeningId],
    );
    if (changed.changes !== 1) return;
    await addEvent(tx, screeningId, 'clarification', at, { item: fromItem }, null, 'screener');
    const row = await itemRow(tx, screeningId);
    if (row !== undefined && Number(row.clarifications) > DESK_SCREEN_CLARIFICATIONS)
      await escalate(tx, screeningId, 'ambiguous', at);
  }

  /** The screener gives up and the operator decides: held as unsure with the missing check explained. */
  async function escalate(tx: Store, id: string, reason: DeskUnsureReason, at: number): Promise<void> {
    screenerMay('hold_for_operator');
    const changed = await tx.run(
      "update desk_items set state = 'held', hold_reason = 'unsure', outcome = 'unsure', updated_at = ? where id = ? and state = 'screening'",
      [at, id],
    );
    if (changed.changes === 1) await addEvent(tx, id, 'unsure', at, { note: unsureNote(reason) }, reason, 'screener');
  }

  /** The screener's one neutral question, drafted from fixed text for the operator to send by hand. */
  async function ask(id: string): Promise<void> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (row?.state !== 'screening' || row.question_id !== null || row.screener === null || row.staged_json === null)
      return;
    screenerMay('ask_question');
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    const screener = row.screener;
    // A screener that only observes drafts nothing (D88): the operator decides with no question asked.
    if (!(await deps.drafts(screener))) {
      await withDeskRegistry(home, (store) => store.transaction((tx) => escalate(tx, id, 'observe_only', now())));
      return;
    }
    let questionId: string;
    try {
      questionId = await deps.draftFixed(screener, staged, `${deskReplyRef(id)}:question`, SCREENER_QUESTION);
    } catch (error) {
      if (!(error instanceof DeskHoldError)) {
        await withDeskRegistry(home, (store) => addEvent(store, id, 'retry', now(), { to: screener }));
        throw error;
      }
      await withDeskRegistry(home, (store) =>
        store.transaction(async (tx) => {
          const at = now();
          const changed = await tx.run(
            "update desk_items set state = 'held', hold_reason = ?, updated_at = ? where id = ? and state = 'screening'",
            [error.reason, at, id],
          );
          if (changed.changes === 1) await addEvent(tx, id, 'held', at, { to: screener }, error.reason);
        }),
      );
      return;
    }
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        const changed = await tx.run(
          "update desk_items set question_id = ?, asked_at = ?, updated_at = ? where id = ? and state = 'screening' and question_id is null",
          [questionId, at, at, id],
        );
        if (changed.changes === 1) await addEvent(tx, id, 'asked', at, { reply: questionId }, null, 'screener');
      }),
    );
  }

  /** After a hand-off reached its receptionist: the sender's thank-you, a draft in the screener's thread. */
  async function notice(id: string): Promise<void> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (
      row?.state !== 'delivered' ||
      Number(row.handoffs) !== 1 ||
      row.notice_id !== null ||
      row.screener === null ||
      row.staged_json === null
    )
      return;
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    // A screener that only observes now drafts no thank-you either; the hand-off itself stands.
    const noticeId = (await deps.drafts(row.screener))
      ? await deps.draftFixed(row.screener, staged, `${deskReplyRef(id)}:notice`, SCREENER_SENDER_NOTICE)
      : null;
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        // Both receptionists have what they need: the staged copy is dropped.
        const changed = await tx.run(
          'update desk_items set notice_id = ?, staged_json = null, updated_at = ? where id = ? and staged_json is not null',
          [noticeId, at, id],
        );
        if (changed.changes === 1)
          await addEvent(
            tx,
            id,
            'notice',
            at,
            noticeId === null ? {} : { reply: noticeId },
            noticeId === null ? 'observe_only' : null,
            'screener',
          );
      }),
    );
  }

  /**
   * The operator's own check of a screened item (S13.18). Only this ends a screening: `impersonation`
   * quarantines and reports, `unconfirmed` holds as unsure, `confirmed` with an independent check hands the
   * item once to the receptionist the approved rules give for a clear item, then drafts the sender's thanks.
   */
  async function resolve(id: string, resolution: DeskScreenResolution): Promise<DeskItem> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (row === undefined) throw new DeskRefusal('No desk item with that id.');
    if (Number(row.handoffs) >= 1)
      throw new DeskRefusal('This item was handed off once already; anything further is yours to do by hand.');
    const waiting =
      (row.state === 'screening' && row.question_id !== null) ||
      (row.state === 'held' &&
        (row.hold_reason === 'unsure' ||
          row.hold_reason === 'suspect' ||
          (row.outcome === 'vetted_real' && row.hold_reason === 'target_unavailable')));
    if (!waiting || row.staged_json === null)
      throw new DeskRefusal('This item is not waiting for a screening decision.');
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    const guard = [id, row.state] as const;
    if (resolution.finding === 'impersonation') {
      if (row.screener !== null) await deps.quarantine(row.screener, staged, deskReplyRef(id));
      await withDeskRegistry(home, (store) =>
        store.transaction(async (tx) => {
          const at = now();
          const changed = await tx.run(
            `update desk_items set state = 'quarantined', outcome = 'scam', hold_reason = null, staged_json = null,
               updated_at = ? where id = ? and state = ? and handoffs = 0`,
            [at, ...guard],
          );
          if (changed.changes === 1)
            await addEvent(
              tx,
              id,
              'quarantined',
              at,
              { report: true, screener: row.screener, note: SCAM_NOTE },
              'impersonation_confirmed',
              'operator',
            );
        }),
      );
    } else if (resolution.finding === 'unconfirmed') {
      const reason = resolution.reason ?? 'proof_missing';
      await withDeskRegistry(home, (store) =>
        store.transaction(async (tx) => {
          const at = now();
          const changed = await tx.run(
            `update desk_items set state = 'held', hold_reason = 'unsure', outcome = 'unsure', updated_at = ?
               where id = ? and state = ? and handoffs = 0`,
            [at, ...guard],
          );
          if (changed.changes === 1)
            await addEvent(tx, id, 'unsure', at, { note: unsureNote(reason) }, reason, 'operator');
        }),
      );
    } else {
      const check = resolution.check;
      if (check === undefined)
        throw new DeskRefusal(
          'Say how you checked: a published directory, a contact already on file or in person. Contact details from the message never count.',
        );
      const rules = await withDeskRegistry(home, (store) => rulesAt(store, Number(row.revision)));
      if (rules === undefined) throw new Error(`desk rules revision ${row.revision} is missing`);
      // The follow-up is what the approved rules give the same item once it is known to be real.
      const follow = matchDeskRule(rules, {
        source: 'linkedin',
        senderFlags: JSON.parse(row.sender_flags_json) as string[],
        verdict: 'clear',
        levelId: 'unknown',
        class: row.class ?? 'unknown',
      });
      let hold: DeskHoldReason | undefined;
      // No routing recursion: one screener transfer, and never to a screener; then the operator.
      if (follow.to === row.screener || (await deps.targetType(follow.to)) === SCREENER_TYPE) hold = 'no_followup';
      else if ((await deps.targetState(follow.to)) !== 'ready') hold = 'target_unavailable';
      if (hold !== undefined) {
        await withDeskRegistry(home, (store) =>
          store.transaction(async (tx) => {
            const at = now();
            const changed = await tx.run(
              `update desk_items set state = 'held', hold_reason = ?, outcome = 'vetted_real', updated_at = ?
                 where id = ? and state = ? and handoffs = 0`,
              [hold, at, ...guard],
            );
            if (changed.changes === 1)
              await addEvent(
                tx,
                id,
                'held',
                at,
                { proposed: follow.to, rule: follow.rule, verdict: 'vetted_real', check },
                hold,
                'operator',
              );
          }),
        );
      } else {
        // The screener's question can no longer be sent once the item belongs to someone else.
        if (row.screener !== null && row.question_id !== null) await deps.revoke(row.screener, row.question_id);
        await withDeskRegistry(home, (store) =>
          store.transaction(async (tx) => {
            const at = now();
            const changed = await tx.run(
              `update desk_items set state = 'assigned', destination = ?, handoffs = 1, outcome = 'vetted_real',
                 hold_reason = null, updated_at = ? where id = ? and state = ? and handoffs = 0`,
              [follow.to, at, ...guard],
            );
            if (changed.changes === 1)
              await addEvent(
                tx,
                id,
                'handed_off',
                at,
                {
                  from: row.screener,
                  to: follow.to,
                  rule: follow.rule,
                  verdict: 'vetted_real',
                  check,
                  generation: 1,
                  note: vettedNote(check),
                },
                'independent_confirmation',
                'operator',
              );
          }),
        );
        return advance(id);
      }
    }
    const after = await withDeskRegistry(home, (store) => itemRow(store, id));
    return toItem(after as ItemRow);
  }

  async function deliver(id: string): Promise<void> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (row === undefined || row.state !== 'assigned' || row.destination === null || row.staged_json === null) return;
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    const destination = row.destination;
    let replyId: string;
    try {
      // A target revoked or paused since routing receives nothing.
      if ((await deps.targetState(destination)) !== 'ready') throw new DeskHoldError('target_unavailable');
      replyId = await deps.deliver(destination, staged, deskReplyRef(id));
    } catch (error) {
      if (!(error instanceof DeskHoldError)) {
        await withDeskRegistry(home, (store) => addEvent(store, id, 'retry', now(), { to: row.destination }));
        throw error;
      }
      await withDeskRegistry(home, (store) =>
        store.transaction(async (tx) => {
          const at = now();
          const changed = await tx.run(
            "update desk_items set state = 'held', hold_reason = ?, updated_at = ? where id = ? and state = 'assigned'",
            [error.reason, at, id],
          );
          if (changed.changes === 1)
            await addEvent(tx, id, 'held', at, { rule: row.rule, to: row.destination }, error.reason);
        }),
      );
      return;
    }
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        // The destination has the item: the staged copy is dropped, unless a hand-off still owes the sender's notice.
        const changed = await tx.run(
          `update desk_items set state = 'delivered', reply_id = ?,
             staged_json = case when handoffs = 1 then staged_json else null end, updated_at = ?
             where id = ? and state = 'assigned'`,
          [replyId, at, id],
        );
        if (changed.changes === 1) await addEvent(tx, id, 'delivered', at, { to: row.destination, reply: replyId });
      }),
    );
  }

  /** Picks up every unfinished item whose worker is gone (after a restart or crash). Returns their ids. */
  async function resume(): Promise<string[]> {
    const at = now();
    // A question nobody answered in time goes to the operator as unsure.
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const stale = await tx.all<{ id: string }>(
          "select id from desk_items where state = 'screening' and asked_at is not null and asked_at <= ?",
          [at - DESK_SCREEN_TIMEOUT_MS],
        );
        for (const { id } of stale) await escalate(tx, id, 'timeout', at);
      }),
    );
    const ids = await withDeskRegistry(home, (store) =>
      store.all<{ id: string }>(
        `select id from desk_items where ${UNFINISHED} and (lease_until is null or lease_until <= ?) order by received_at`,
        [at],
      ),
    );
    const done: string[] = [];
    for (const { id } of ids) {
      try {
        await advance(id);
        done.push(id);
      } catch {
        // Stays pending; the next resume tries again.
      }
    }
    return done;
  }

  return { accept, advance, resume, resolve };
}

/** The reference a desk item's held reply is filed under at its destination. */
export const deskReplyRef = (itemId: string) => `desk:${itemId}`;
