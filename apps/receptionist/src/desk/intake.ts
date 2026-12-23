// Shared intake through the install desk (S13.17 LinkedIn, PANT-3240; S13.20 mail and calls, PANT-3243;
// D103): one enrolled connection per provider, every arrival routed exactly once by the approved ordered
// rules, and its history kept in the registry.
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
// Mail comes in pages from one cursor per connection and mailbox: the page's receipts and the moved cursor
// are one transaction, so a replayed page adds nothing and the cursor never goes back. A call is admitted
// once per call id and answered once: the decision is code only (no model is waited on) and has a time
// limit; whatever gets there first, the decision or the approved default at the limit, is the one answer,
// and a repeated webhook gets that same answer.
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
  // A call whose decision did not finish within its time limit; the approved default answered it.
  'decision_timeout',
] as const;
export type DeskHoldReason = (typeof DESK_HOLD_REASONS)[number];

export const DESK_EVENT_TYPES = ['received', 'duplicate', 'assigned', 'held', 'delivered', 'retry'] as const;
export type DeskEventType = (typeof DESK_EVENT_TYPES)[number];

/** Where an enrolled desk connection takes arrivals from. */
export const DESK_PROVIDERS = ['linkedin', 'mail', 'call'] as const;
export type DeskProvider = (typeof DESK_PROVIDERS)[number];

/** How long a call's routing decision may take before the approved default answers it. */
export const DESK_CALL_BUDGET_MS = 1_500;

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
  /**
   * `item:<provider id>` for a signed arrival, `paste:<submission id>` for a manual paste,
   * `mail:<mailbox>:<uidvalidity>:<uid>` for a mail message.
   */
  dedupeKey: string;
}

export interface DeskItem {
  id: string;
  connectionId: string;
  generation: number;
  source: DeskProvider;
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
  /** The receptionist that answered a call item; null for mail and LinkedIn. */
  answer: string | null;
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
  provider: DeskProvider;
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
  facts(arrival: StagedArrival, source: DeskProvider): Promise<{ verdict: 'clear' | 'suspect'; flags: string[] }>;
  /** One class from the bounded text, or `unknown`. */
  classify(text: string): Promise<DeskClass | 'unknown'>;
  /** The state of a receptionist of this install, or undefined. */
  targetState(slug: string): Promise<string | undefined>;
  /**
   * Hands the item to its destination, which holds a reply for manual sending under `ref`. Must be
   * idempotent by `ref`: when a reply under it exists already, return that one. Returns the reply id.
   * Throws DeskHoldError when the destination refuses for a reason the operator must decide.
   */
  deliver(slug: string, arrival: StagedArrival, ref: string, source: DeskProvider): Promise<string>;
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
  provider: DeskProvider;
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

async function activeConnectionIn(store: Store, provider: DeskProvider): Promise<DeskConnection | undefined> {
  const row = await store.get<ConnectionRow>("select * from desk_connections where provider = ? and state = 'active'", [
    provider,
  ]);
  return row === undefined ? undefined : toConnection(row);
}

const PROVIDER_NAMES: Record<DeskProvider, string> = { linkedin: 'LinkedIn', mail: 'mail', call: 'call' };

/** The install's active desk connection for one provider (LinkedIn unless said), or undefined. */
export function activeDeskConnection(
  home: HomePath,
  provider: DeskProvider = 'linkedin',
): Promise<DeskConnection | undefined> {
  return withDeskRegistry(home, (store) => activeConnectionIn(store, provider));
}

/**
 * Enrolls the install's one connection of a provider (LinkedIn unless said): a new connection id under the
 * next generation. Refused while one is active, so the same account or line is never registered twice
 * (the fenced lease); rotate by disconnecting first, which drains the old one.
 */
export function enrollDeskConnection(
  home: HomePath,
  account: string,
  now: () => number = () => Date.now(),
  provider: DeskProvider = 'linkedin',
): Promise<DeskConnection> {
  const enrolled = new DeskRefusal(
    `A ${PROVIDER_NAMES[provider]} desk connection is enrolled already. Disconnect it first.`,
  );
  return withDeskRegistry(home, async (store) => {
    try {
      return await store.transaction(async (tx) => {
        if ((await activeConnectionIn(tx, provider)) !== undefined) throw enrolled;
        const last = await tx.get<{ g: number | null }>(
          'select max(generation) as g from desk_connections where provider = ?',
          [provider],
        );
        const generation = Number(last?.g ?? 0) + 1;
        const at = now();
        const id = `dc_${randomUUID().replaceAll('-', '')}`;
        await tx.run(
          "insert into desk_connections (connection_id, provider, account, generation, state, created_at, updated_at) values (?, ?, ?, ?, 'active', ?, ?)",
          [id, provider, account, generation, at, at],
        );
        const row = await tx.get<ConnectionRow>('select * from desk_connections where connection_id = ?', [id]);
        return toConnection(row as ConnectionRow);
      });
    } catch (error) {
      if (!(error instanceof DeskRefusal) && /UNIQUE/i.test(String(error))) throw enrolled;
      throw error;
    }
  });
}

/** Drains a provider's active connection: it admits nothing more; its items, decisions and cursor stay. */
export function drainDeskConnection(
  home: HomePath,
  now: () => number = () => Date.now(),
  provider: DeskProvider = 'linkedin',
): Promise<DeskConnection | undefined> {
  return withDeskRegistry(home, async (store) => {
    const active = await activeConnectionIn(store, provider);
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
  source: DeskProvider;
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
  answer: string | null;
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
  answer: row.answer,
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

/** One page of a shared mailbox, read from the stored cursor. */
export interface DeskMailPage {
  connectionId: string;
  /** The mailbox name on the connection, e.g. `INBOX`. */
  mailbox: string;
  uidValidity: string;
  /** The mailbox's next UID after this page (IMAP UIDNEXT). */
  next: number;
  messages: { uid: number; from: string; name: string; text: string }[];
}

export interface DeskMailCursor {
  mailbox: string;
  uidValidity: string;
  next: number;
}

/** An incoming call as the call line's own receptionist saw it: ids and code facts, never the number. */
export interface DeskCall {
  connectionId: string;
  /** The carrier's call id: one item per call, whatever the webhook is delivered again. */
  callId: string;
  /** The caller's contact id as the line's receptionist derived it (never the number itself). */
  caller: string;
  /** Code facts from the carrier, e.g. its attestation. */
  flags: string[];
  verdict: 'clear' | 'suspect';
}

export interface DeskCallAnswer {
  item: DeskItem;
  /** The receptionist that answers the call. */
  answer: string;
  duplicate: boolean;
}

async function cursorIn(store: Store, connectionId: string, mailbox: string): Promise<DeskMailCursor | undefined> {
  const row = await store.get<{ uid_validity: string; next_uid: number }>(
    'select uid_validity, next_uid from desk_cursors where connection_id = ? and mailbox = ?',
    [connectionId, mailbox],
  );
  return row === undefined ? undefined : { mailbox, uidValidity: row.uid_validity, next: Number(row.next_uid) };
}

/** Where a mailbox's next page starts on a connection, or undefined before its first page. */
export function deskMailCursor(home: HomePath, connectionId: string, mailbox: string) {
  return withDeskRegistry(home, (store) => cursorIn(store, connectionId, mailbox));
}

export function createDeskRouter(home: HomePath, deps: DeskRouterDeps) {
  const now = deps.now ?? (() => Date.now());

  /**
   * Stores one arrival inside the caller's transaction, or records a duplicate of the item already
   * stored under the same key. The rule revision is pinned here, before anything is acknowledged.
   */
  async function admitIn(
    tx: Store,
    connection: ConnectionRow,
    dedupeKey: string,
    threadKey: string,
    staged: StagedArrival | null,
    at: number,
  ): Promise<{ id: string; duplicate: boolean }> {
    const existing = await tx.get<ItemRow>('select * from desk_items where connection_id = ? and dedupe_key = ?', [
      connection.connection_id,
      dedupeKey,
    ]);
    if (existing !== undefined) {
      await addEvent(tx, existing.id, 'duplicate', at);
      return { id: existing.id, duplicate: true };
    }
    const latest = await tx.get<{ revision: number }>(
      'select revision from desk_rule_revisions order by revision desc limit 1',
    );
    if (latest === undefined) throw new DeskRefusal('No desk rules are approved yet, so nothing can be routed.');
    const id = `di_${randomUUID().replaceAll('-', '')}`;
    await tx.run(
      `insert into desk_items (id, connection_id, generation, dedupe_key, source, thread_key, revision, state,
         staged_json, received_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?)`,
      [
        id,
        connection.connection_id,
        Number(connection.generation),
        dedupeKey,
        connection.provider,
        threadKey,
        Number(latest.revision),
        staged === null ? null : JSON.stringify(staged),
        at,
        at,
      ],
    );
    await addEvent(tx, id, 'received', at, {
      connection: connection.connection_id,
      generation: Number(connection.generation),
      revision: Number(latest.revision),
    });
    return { id, duplicate: false };
  }

  async function activeById(tx: Store, connectionId: string, providers: readonly DeskProvider[]) {
    const connection = await tx.get<ConnectionRow>(
      "select * from desk_connections where connection_id = ? and state = 'active'",
      [connectionId],
    );
    if (connection === undefined || !providers.includes(connection.provider))
      throw new DeskRefusal('No active desk connection with that id.');
    return connection;
  }

  /** Admits one text arrival (LinkedIn, or one mail message), then routes it unless it was seen before. */
  async function accept(arrival: DeskArrival): Promise<DeskResult> {
    const admitted = await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const connection = await activeById(tx, arrival.connectionId, ['linkedin', 'mail']);
        const staged: StagedArrival = { profile: arrival.profile, name: arrival.name, text: arrival.text };
        return admitIn(
          tx,
          connection,
          arrival.dedupeKey,
          deskThreadKey(arrival.connectionId, arrival.profile),
          staged,
          now(),
        );
      }),
    );
    const item = await advance(admitted.id);
    return { item, duplicate: admitted.duplicate };
  }

  /**
   * Admits one page of a shared mailbox read from its cursor: every message's receipt and the moved
   * cursor in one transaction, so a crash leaves either both or neither, and a replayed page adds no item.
   * Within one UIDVALIDITY the cursor only moves forward; a new UIDVALIDITY starts a new epoch. Each new
   * message is then routed like any arrival; one that cannot finish now stays pending for `resume`.
   */
  async function acceptMailPage(page: DeskMailPage): Promise<{ results: DeskResult[]; cursor: DeskMailCursor }> {
    if (!Number.isSafeInteger(page.next) || page.next < 1) throw new DeskRefusal('The mail page has no next UID.');
    for (const m of page.messages) {
      if (!Number.isSafeInteger(m.uid) || m.uid < 1) throw new DeskRefusal('A mail message has no UID.');
    }
    const admitted = await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const connection = await activeById(tx, page.connectionId, ['mail']);
        const at = now();
        const ids: { id: string; duplicate: boolean }[] = [];
        for (const m of page.messages) {
          const profile = m.from.trim().toLowerCase();
          ids.push(
            await admitIn(
              tx,
              connection,
              `mail:${page.mailbox}:${page.uidValidity}:${m.uid}`,
              deskThreadKey(page.connectionId, profile),
              { profile, name: m.name, text: m.text },
              at,
            ),
          );
        }
        const seen = page.messages.reduce((max, m) => Math.max(max, m.uid + 1), page.next);
        const stored = await cursorIn(tx, page.connectionId, page.mailbox);
        const next =
          stored !== undefined && stored.uidValidity === page.uidValidity ? Math.max(stored.next, seen) : seen;
        await tx.run(
          `insert into desk_cursors (connection_id, mailbox, uid_validity, next_uid, updated_at) values (?, ?, ?, ?, ?)
             on conflict (connection_id, mailbox) do update set uid_validity = excluded.uid_validity,
             next_uid = excluded.next_uid, updated_at = excluded.updated_at`,
          [page.connectionId, page.mailbox, page.uidValidity, next, at],
        );
        return { ids, cursor: { mailbox: page.mailbox, uidValidity: page.uidValidity, next } };
      }),
    );
    const results: DeskResult[] = [];
    for (const { id, duplicate } of admitted.ids) {
      let item: DeskItem;
      try {
        item = duplicate ? await readItem(id) : await advance(id);
      } catch {
        item = await readItem(id); // Stays pending; the next resume tries again.
      }
      results.push({ item, duplicate });
    }
    return { results, cursor: admitted.cursor };
  }

  async function readItem(id: string): Promise<DeskItem> {
    const row = await withDeskRegistry(home, (store) => itemRow(store, id));
    return toItem(row as ItemRow);
  }

  /**
   * Admits one incoming call on the call connection and returns the receptionist that answers it. The call
   * id is the key: a repeated webhook is the same item and gets the same answer. The decision uses code
   * facts only (no model is waited on) and is held to `budgetMs`: past it, the approved default answers.
   * Whichever of the two is stored first is the one answer. A suspect caller, a destination that cannot
   * take the call, or a caller an earlier call gave to another receptionist is held for the operator and
   * answered by the approved default when it is ready, else by the line's own receptionist.
   */
  async function admitCall(call: DeskCall, opts: { budgetMs?: number } = {}): Promise<DeskCallAnswer> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(call.callId)) throw new DeskRefusal('The call has no usable id.');
    const admitted = await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const connection = await activeById(tx, call.connectionId, ['call']);
        const result = await admitIn(
          tx,
          connection,
          `call:${call.callId}`,
          deskThreadKey(call.connectionId, call.caller),
          null,
          now(),
        );
        const row = (await itemRow(tx, result.id)) as ItemRow;
        const rules = await rulesAt(tx, Number(row.revision));
        if (rules === undefined) throw new Error(`desk rules revision ${row.revision} is missing`);
        return { ...result, row, rules, entry: connection.account };
      }),
    );
    if (admitted.row.answer === null) {
      const budget = opts.budgetMs ?? DESK_CALL_BUDGET_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), budget);
      });
      const decision = decideCall(admitted.row, admitted.rules, admitted.entry, call).catch(() => 'failed' as const);
      const first = await Promise.race([decision, limit]);
      clearTimeout(timer);
      if (first !== 'decided') {
        // The decision is late or failed: the approved default answers, and a late decision stores nothing.
        await commitAnswer(admitted.row.id, {
          state: 'held',
          rule: null,
          to: admitted.rules.default,
          category: 'other',
          verdict: call.verdict,
          flags: call.flags,
          hold: 'decision_timeout',
          answer: admitted.rules.default,
          revision: Number(admitted.row.revision),
        });
      }
    }
    const item = await readItem(admitted.row.id);
    return { item, answer: item.answer ?? admitted.entry, duplicate: admitted.duplicate };
  }

  async function decideCall(row: ItemRow, rules: DeskRules, entry: string, call: DeskCall): Promise<'decided'> {
    const facts: DeskFacts = {
      source: 'call',
      senderFlags: call.flags,
      verdict: call.verdict,
      // Carrier data gives no level, and there is no text yet to classify: nothing waits on a model.
      levelId: 'unknown',
      class: 'unknown',
    };
    const match = matchDeskRule(rules, facts);
    let hold: DeskHoldReason | undefined;
    if (call.verdict === 'suspect') hold = 'suspect';
    else if ((await deps.targetState(match.to)) !== 'ready') hold = 'target_unavailable';
    else {
      const earlier = await earlierOwner(row);
      if (earlier !== undefined && earlier !== match.to) hold = 'thread_owner_conflict';
    }
    let answer = match.to;
    if (hold !== undefined) answer = (await deps.targetState(rules.default)) === 'ready' ? rules.default : entry;
    await commitAnswer(row.id, {
      state: hold === undefined ? 'delivered' : 'held',
      rule: match.rule,
      to: match.to,
      category: call.verdict === 'suspect' ? 'scam' : match.category,
      verdict: call.verdict,
      flags: call.flags,
      hold: hold ?? null,
      answer,
      revision: Number(row.revision),
    });
    return 'decided';
  }

  /** Stores a call's one answer; a second attempt (the late one of decision and limit) changes nothing. */
  async function commitAnswer(
    id: string,
    d: {
      state: 'delivered' | 'held';
      rule: string | null;
      to: string;
      category: DeskItem['category'];
      verdict: 'clear' | 'suspect';
      flags: readonly string[];
      hold: DeskHoldReason | null;
      answer: string;
      revision: number;
    },
  ): Promise<void> {
    await withDeskRegistry(home, (store) =>
      store.transaction(async (tx) => {
        const at = now();
        const changed = await tx.run(
          `update desk_items set state = ?, rule = ?, destination = ?, category = ?, class = 'unknown', verdict = ?,
             sender_flags_json = ?, hold_reason = ?, answer = ?, updated_at = ? where id = ? and answer is null`,
          [d.state, d.rule, d.to, d.category, d.verdict, JSON.stringify(d.flags), d.hold, d.answer, at, id],
        );
        if (changed.changes !== 1) return;
        const data = {
          rule: d.rule,
          to: d.to,
          category: d.category,
          class: 'unknown',
          verdict: d.verdict,
          revision: d.revision,
        };
        if (d.state === 'held') await addEvent(tx, id, 'held', at, { ...data, answer: d.answer }, d.hold);
        else {
          await addEvent(tx, id, 'assigned', at, data);
          await addEvent(tx, id, 'delivered', at, { to: d.to, answer: d.answer });
        }
      }),
    );
  }

  /** The receptionist an earlier item of the same thread was given to, if any. */
  async function earlierOwner(row: ItemRow): Promise<string | undefined> {
    const earlier = await withDeskRegistry(home, (store) =>
      store.get<{ destination: string }>(
        `select destination from desk_items where connection_id = ? and thread_key = ? and id != ?
           and state in ('assigned', 'delivered') and destination is not null order by received_at limit 1`,
        [row.connection_id, row.thread_key, row.id],
      ),
    );
    return earlier?.destination;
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
    const evidence = await deps.facts(staged, row.source);
    const cls = await deps.classify(staged.text);
    const facts: DeskFacts = {
      source: row.source,
      senderFlags: evidence.flags,
      verdict: evidence.verdict,
      // Only independently verified install routing metadata could give a level; a pasted or signed
      // LinkedIn message or a mail message carries none, so whatever the text claims, the level is unknown.
      levelId: 'unknown',
      class: cls,
    };
    const match = matchDeskRule(rules, facts);
    let hold: DeskHoldReason | undefined;
    if (evidence.verdict === 'suspect') hold = 'suspect';
    else if ((await deps.targetState(match.to)) !== 'ready') hold = 'target_unavailable';
    else {
      const earlier = await earlierOwner(row);
      if (earlier !== undefined && earlier !== match.to) hold = 'thread_owner_conflict';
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
      replyId = await deps.deliver(row.destination, staged, deskReplyRef(id), row.source);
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
        // A call is answered while its webhook waits, never later: only text items are picked up again.
        "select id from desk_items where source != 'call' and state in ('received', 'assigned') and (lease_until is null or lease_until <= ?) order by received_at",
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

  return { accept, acceptMailPage, admitCall, advance, resume };
}

/** The reference a desk item's held reply is filed under at its destination. */
export const deskReplyRef = (itemId: string) => `desk:${itemId}`;
