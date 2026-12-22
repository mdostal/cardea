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

export const DESK_ITEM_STATES = ['received', 'assigned', 'delivered', 'held'] as const;
export type DeskItemState = (typeof DESK_ITEM_STATES)[number];

/** Why an item waits for the operator. Fixed codes; the operator's surfaces explain each. */
export const DESK_HOLD_REASONS = [
  'suspect',
  'target_unavailable',
  'thread_owner_conflict',
  'destination_refused',
] as const;
export type DeskHoldReason = (typeof DESK_HOLD_REASONS)[number];

export const DESK_EVENT_TYPES = ['received', 'duplicate', 'assigned', 'held', 'delivered', 'retry'] as const;
export type DeskEventType = (typeof DESK_EVENT_TYPES)[number];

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
  receivedAt: string;
  updatedAt: string;
}

export interface DeskEvent {
  seq: number;
  type: DeskEventType;
  actor: 'router' | 'operator';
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
  actor: 'router' | 'operator' = 'router',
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
      actor: 'router' | 'operator';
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

/** Claims an unfinished item for this worker; false when it is finished or another worker holds it. */
async function claim(store: Store, id: string, at: number): Promise<boolean> {
  const result = await store.run(
    "update desk_items set lease_until = ? where id = ? and state in ('received', 'assigned') and (lease_until is null or lease_until <= ?)",
    [at + DESK_LEASE_MS, id, at],
  );
  return result.changes === 1;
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
        await deliver(id);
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
    let hold: DeskHoldReason | undefined;
    if (evidence.verdict === 'suspect') hold = 'suspect';
    else if ((await deps.targetState(match.to)) !== 'ready') hold = 'target_unavailable';
    else {
      const earlier = await withDeskRegistry(home, (store) =>
        store.get<{ destination: string }>(
          `select destination from desk_items where connection_id = ? and thread_key = ? and id != ?
             and state in ('assigned', 'delivered') and destination is not null order by received_at limit 1`,
          [row.connection_id, row.thread_key, id],
        ),
      );
      if (earlier !== undefined && earlier.destination !== match.to) hold = 'thread_owner_conflict';
    }
    const category = evidence.verdict === 'suspect' ? 'scam' : match.category;
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        const changed = await tx.run(
          `update desk_items set state = ?, rule = ?, destination = ?, category = ?, class = ?, verdict = ?,
             sender_flags_json = ?, hold_reason = ?, updated_at = ? where id = ? and state = 'received'`,
          [
            hold === undefined ? 'assigned' : 'held',
            match.rule,
            match.to,
            category,
            cls,
            evidence.verdict,
            JSON.stringify(evidence.flags),
            hold ?? null,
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
        await addEvent(tx, id, hold === undefined ? 'assigned' : 'held', at, data, hold ?? null);
      }),
    );
  }

  async function deliver(id: string): Promise<void> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    if (row === undefined || row.state !== 'assigned' || row.destination === null || row.staged_json === null) return;
    const staged = JSON.parse(row.staged_json) as StagedArrival;
    let replyId: string;
    try {
      replyId = await deps.deliver(row.destination, staged, deskReplyRef(id));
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
        // The destination has the item: the staged copy is dropped.
        const changed = await tx.run(
          "update desk_items set state = 'delivered', reply_id = ?, staged_json = null, updated_at = ? where id = ? and state = 'assigned'",
          [replyId, at, id],
        );
        if (changed.changes === 1) await addEvent(tx, id, 'delivered', at, { to: row.destination, reply: replyId });
      }),
    );
  }

  /** Picks up every unfinished item whose worker is gone (after a restart or crash). Returns their ids. */
  async function resume(): Promise<string[]> {
    const at = now();
    const ids = await withDeskRegistry(home, (store) =>
      store.all<{ id: string }>(
        "select id from desk_items where state in ('received', 'assigned') and (lease_until is null or lease_until <= ?) order by received_at",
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

  return { accept, advance, resume };
}

/** The reference a desk item's held reply is filed under at its destination. */
export const deskReplyRef = (itemId: string) => `desk:${itemId}`;
