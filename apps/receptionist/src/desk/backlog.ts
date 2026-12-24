// The operator's desk backlog (S13.19, PANT-3242, D103, G5): one row per desk item, folded from its own
// append-only event log, so the Inbox list and the install daily report show the same item ids, the same
// states and the same timelines.
//
//   listDeskBacklog    the live view: every item received so far, newest last, with stable cursor paging
//                      by receipt time and id, a category filter and an independent waiting filter.
//   deskBacklogReport  the same fold at a fixed cutoff (the end of one UTC day): every item that arrived or
//                      changed in that day plus every item still waiting at the cutoff, once each, with
//                      totals and a separate waiting count.
//
// A row carries ids, enums and operator slugs only. Sender names, profiles and text never reach it: the
// event data holds none of them, and the fold reads only the fields named below.
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import {
  type DeskActor,
  type DeskEventType,
  type DeskHoldReason,
  type DeskItem,
  type DeskItemState,
  withDeskRegistry,
} from './intake.js';
import type { DESK_CATEGORIES } from './rules.js';

export type DeskCategory = (typeof DESK_CATEGORIES)[number];

export interface DeskBacklogStep {
  seq: number;
  type: DeskEventType;
  actor: DeskActor;
  reason: string | null;
  at: string;
}

export interface DeskBacklogRow {
  id: string;
  source: 'linkedin';
  /** The rule that fired (`default` when nothing matched), or null before routing. */
  rule: string | null;
  /** The rules revision the item was received under. */
  revision: number;
  /** Set once at routing and kept through a hand-off; null while the item still waits to be routed. */
  category: DeskCategory | null;
  /** The receptionist that holds the item now: the destination, the screener, or the hand-off target. */
  receptionist: string | null;
  outcome: DeskItem['outcome'];
  status: DeskItemState;
  holdReason: DeskHoldReason | null;
  /** The item needs the operator: held, or a screener question waiting to be sent and checked. */
  waiting: boolean;
  /** The last delivery attempt failed and will be retried. */
  failed: boolean;
  receivedAt: string;
  /** The time of the last event up to the cutoff. */
  updatedAt: string;
  timeline: DeskBacklogStep[];
}

interface EventRow {
  seq: number;
  item_id: string;
  type: DeskEventType;
  actor: DeskActor;
  reason: string | null;
  data_json: string;
  at: number;
}

interface ItemHead {
  id: string;
  source: 'linkedin';
  revision: number;
  received_at: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * Folds one item's events, oldest first, into its backlog row. Only events before `cutoff` (epoch ms)
 * count, so the same item reads the same in the live list and in a report for a day that has ended.
 */
export function projectDeskItem(head: ItemHead, events: readonly EventRow[], cutoff: number): DeskBacklogRow {
  const row: DeskBacklogRow = {
    id: head.id,
    source: head.source,
    rule: null,
    revision: Number(head.revision),
    category: null,
    receptionist: null,
    outcome: null,
    status: 'received',
    holdReason: null,
    waiting: false,
    failed: false,
    receivedAt: iso(Number(head.received_at)),
    updatedAt: iso(Number(head.received_at)),
    timeline: [],
  };
  let asked = false;
  for (const e of events) {
    const at = Number(e.at);
    if (at >= cutoff) break;
    const data = JSON.parse(e.data_json) as Record<string, unknown>;
    row.timeline.push({ seq: Number(e.seq), type: e.type, actor: e.actor, reason: e.reason, at: iso(at) });
    // A replay is shown in the timeline but is not a change: it moves neither the time nor the failure.
    if (e.type !== 'duplicate') row.updatedAt = iso(at);
    if (e.type !== 'retry' && e.type !== 'duplicate') row.failed = false;
    switch (e.type) {
      case 'received':
        if (typeof data.revision === 'number') row.revision = data.revision;
        break;
      case 'assigned':
      case 'screening':
      case 'held': {
        row.status = e.type;
        row.holdReason = e.type === 'held' ? (e.reason as DeskHoldReason | null) : null;
        if (e.type === 'screening') asked = false;
        // The route sets the rule, the receptionist and the category; the category is never changed later.
        if (row.category === null && typeof data.category === 'string') row.category = data.category as DeskCategory;
        if (text(data.rule) !== null && row.rule === null) row.rule = text(data.rule);
        if (text(data.to) !== null) row.receptionist = text(data.to);
        if (data.verdict === 'vetted_real') row.outcome = 'vetted_real';
        break;
      }
      case 'delivered':
        row.status = 'delivered';
        row.holdReason = null;
        break;
      case 'retry':
        row.failed = true;
        break;
      case 'asked':
        asked = true;
        break;
      case 'unsure':
        row.status = 'held';
        row.holdReason = 'unsure';
        row.outcome = 'unsure';
        break;
      case 'quarantined':
        row.status = 'quarantined';
        row.holdReason = null;
        row.outcome = 'scam';
        break;
      case 'handed_off':
        row.status = 'assigned';
        row.holdReason = null;
        row.outcome = 'vetted_real';
        if (text(data.to) !== null) row.receptionist = text(data.to);
        break;
      default:
        // duplicate, clarification and notice change no state.
        break;
    }
  }
  row.waiting = row.status === 'held' || (row.status === 'screening' && asked);
  return row;
}

export interface DeskBacklogFilter {
  category?: DeskCategory | undefined;
  waiting?: boolean | undefined;
}

export const DESK_BACKLOG_MAX_LIMIT = 100;

/** An opaque cursor: the receipt time and id of the last row of the previous page. */
export function encodeDeskCursor(row: Pick<DeskBacklogRow, 'receivedAt' | 'id'>): string {
  return Buffer.from(`${Date.parse(row.receivedAt)}:${row.id}`, 'utf8').toString('base64url');
}

export class DeskCursorError extends Error {
  constructor() {
    super('That page cursor is not one this desk handed out.');
    this.name = 'DeskCursorError';
  }
}

function decodeDeskCursor(cursor: string): { at: number; id: string } {
  const raw = Buffer.from(cursor, 'base64url').toString('utf8');
  const m = /^(\d{1,15}):(di_[a-f0-9]{32})$/.exec(raw);
  if (m === null) throw new DeskCursorError();
  return { at: Number(m[1]), id: m[2] as string };
}

const matches = (row: DeskBacklogRow, filter: DeskBacklogFilter) =>
  (filter.category === undefined || row.category === filter.category) &&
  (filter.waiting === undefined || row.waiting === filter.waiting);

const BATCH = 200;

/**
 * Walks items received before `cutoff` in (received_at, id) order after `after`, folds each and yields
 * the rows `keep` accepts. Rows come in a stable order, so a cursor names one place in it for good.
 */
async function* walk(
  store: Store,
  cutoff: number,
  after: { at: number; id: string } | undefined,
): AsyncGenerator<DeskBacklogRow> {
  let at = after?.at ?? -1;
  let id = after?.id ?? '';
  for (;;) {
    const heads = await store.all<ItemHead>(
      `select id, source, revision, received_at from desk_items
         where received_at < ? and (received_at > ? or (received_at = ? and id > ?))
         order by received_at, id limit ?`,
      [cutoff, at, at, id, BATCH],
    );
    if (heads.length === 0) return;
    const ids = heads.map((h) => h.id);
    const events = await store.all<EventRow>(
      `select seq, item_id, type, actor, reason, data_json, at from desk_item_events
         where item_id in (${ids.map(() => '?').join(', ')}) order by seq`,
      ids,
    );
    const byItem = new Map<string, EventRow[]>();
    for (const e of events) byItem.set(e.item_id, [...(byItem.get(e.item_id) ?? []), e]);
    for (const head of heads) yield projectDeskItem(head, byItem.get(head.id) ?? [], cutoff);
    const last = heads[heads.length - 1] as ItemHead;
    at = Number(last.received_at);
    id = last.id;
    if (heads.length < BATCH) return;
  }
}

export interface DeskBacklogPage {
  items: DeskBacklogRow[];
  /** Pass back for the next page; null on the last one. */
  next: string | null;
}

async function page(
  rows: AsyncIterable<DeskBacklogRow>,
  limit: number,
  keep: (row: DeskBacklogRow) => boolean,
): Promise<DeskBacklogPage> {
  const items: DeskBacklogRow[] = [];
  let more = false;
  for await (const row of rows) {
    if (!keep(row)) continue;
    if (items.length === limit) {
      more = true;
      break;
    }
    items.push(row);
  }
  const last = items.at(-1);
  return { items, next: more && last !== undefined ? encodeDeskCursor(last) : null };
}

const clampLimit = (limit: number | undefined) => Math.max(1, Math.min(DESK_BACKLOG_MAX_LIMIT, limit ?? 50));

/** The live backlog: every item received so far, in receipt order. */
export function listDeskBacklog(
  home: HomePath,
  options: DeskBacklogFilter & { cursor?: string | undefined; limit?: number | undefined; now?: number },
): Promise<DeskBacklogPage> {
  const after = options.cursor === undefined ? undefined : decodeDeskCursor(options.cursor);
  const cutoff = (options.now ?? Date.now()) + 1;
  return withDeskRegistry(home, (store) =>
    page(walk(store, cutoff, after), clampLimit(options.limit), (row) => matches(row, options)),
  );
}

const DAY_MS = 86_400_000;

export interface DeskBacklogTotals {
  items: number;
  categories: Record<DeskCategory | 'unrouted', number>;
  waiting: number;
}

export interface DeskBacklogReport extends DeskBacklogPage {
  day: string;
  start: string;
  cutoff: string;
  /** Over the whole report, before the filters and paging. */
  totals: DeskBacklogTotals;
}

/** In the report: arrived or changed in [start, cutoff), or still waiting at the cutoff. */
function inPeriod(row: DeskBacklogRow, start: number): boolean {
  if (row.waiting) return true;
  return row.timeline.some((s) => s.type !== 'duplicate' && Date.parse(s.at) >= start);
}

/** The install's desk report for one UTC day, from the same fold as the live list. */
export function deskBacklogReport(
  home: HomePath,
  day: string,
  options: DeskBacklogFilter & { cursor?: string | undefined; limit?: number | undefined } = {},
): Promise<DeskBacklogReport> {
  const start = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(start) || iso(start).slice(0, 10) !== day) throw new RangeError(`not a UTC date: ${day}`);
  return deskBacklogWindow(home, day, start, start + DAY_MS, options);
}

/**
 * The same report over any window [start, cutoff) that `day` names: the operator's daily brief reports
 * a local day, 23 to 25 hours long (PANT-3340), from this one report rather than a second one.
 */
export function deskBacklogWindow(
  home: HomePath,
  day: string,
  start: number,
  cutoff: number,
  options: DeskBacklogFilter & { cursor?: string | undefined; limit?: number | undefined } = {},
): Promise<DeskBacklogReport> {
  if (!Number.isFinite(start) || !Number.isFinite(cutoff) || cutoff <= start) throw new RangeError('not a window');
  const after = options.cursor === undefined ? undefined : decodeDeskCursor(options.cursor);
  return withDeskRegistry(home, async (store) => {
    const totals: DeskBacklogTotals = {
      items: 0,
      categories: { scam: 0, lead: 0, reverse_call_check: 0, other: 0, unrouted: 0 },
      waiting: 0,
    };
    for await (const row of walk(store, cutoff, undefined)) {
      if (!inPeriod(row, start)) continue;
      totals.items += 1;
      totals.categories[row.category ?? 'unrouted'] += 1;
      if (row.waiting) totals.waiting += 1;
    }
    const found = await page(
      walk(store, cutoff, after),
      clampLimit(options.limit),
      (row) => inPeriod(row, start) && matches(row, options),
    );
    return { day, start: iso(start), cutoff: iso(cutoff), totals, ...found };
  });
}
