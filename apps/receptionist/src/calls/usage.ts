// Usage facts per finished conversation (PANT-2889, D8). The `usage.recorded` event of a session is
// written into `call_usage` with its call, in the call's one end-of-call transaction, so every finished
// call and meeting carries its usage. Facts only: amounts per capability, adapter and unit; no price.
import type { ConversationEvent } from '../events/types.js';
import { USAGE_CAPABILITIES, USAGE_UNITS, type UsageCapability, type UsageUnit } from '../events/types.js';
import type { UsageItem } from '../events/usage.js';
import type { Store } from '../store/sqlite.js';

/** The usage of one finished call or meeting. */
export interface CallUsage {
  callId: string;
  startedAt: string;
  endedAt: string;
  channelId: string;
  /** The meeting the conversation was held in; null for every other call. */
  meetingId: string | null;
  items: UsageItem[];
}

/** The items of the session's `usage.recorded` event; the last one wins when there are several. */
export function usageOf(events: readonly ConversationEvent[]): UsageItem[] {
  const found = events.findLast((event) => event.type === 'usage.recorded');
  return found?.type === 'usage.recorded' ? found.data.items : [];
}

/** Writes a call's usage items; amounts of the same capability, adapter and unit add up. */
export async function writeUsage(tx: Store, callId: string, items: readonly UsageItem[]): Promise<void> {
  for (const item of items) {
    await tx.run(
      `insert into call_usage (call_id, capability, adapter_id, unit, amount) values (?, ?, ?, ?, ?)
         on conflict(call_id, capability, adapter_id, unit) do update set amount = amount + excluded.amount`,
      [callId, item.capability, item.adapterId, item.unit, item.amount],
    );
  }
}

interface UsageRow {
  call_id: string;
  started_at: string;
  ended_at: string;
  channel_id: string;
  meeting_id: string | null;
  capability: string | null;
  adapter_id: string | null;
  unit: string | null;
  amount: number | null;
}

const isCapability = (v: string | null): v is UsageCapability => (USAGE_CAPABILITIES as readonly unknown[]).includes(v);
const isUnit = (v: string | null): v is UsageUnit => (USAGE_UNITS as readonly unknown[]).includes(v);

/** A page of usage: the calls, and the cursor of the next (older) page, or null when this was the last. */
export interface UsagePage {
  calls: CallUsage[];
  next: string | null;
}

export interface UsageQuery {
  limit: number;
  /** Only calls that ended strictly after this ISO time (as `toISOString` writes it). */
  endedAfter?: string | undefined;
  /** The `next` cursor of the previous page. */
  cursor?: string | undefined;
}

export class UsageCursorError extends Error {
  constructor() {
    super('That page cursor is not one usage.list handed out.');
    this.name = 'UsageCursorError';
  }
}

/** An opaque cursor: the end time and id of the last call of the previous page. */
export function encodeUsageCursor(call: Pick<CallUsage, 'endedAt' | 'callId'>): string {
  return Buffer.from(JSON.stringify([call.endedAt, call.callId]), 'utf8').toString('base64url');
}

function decodeUsageCursor(cursor: string): { endedAt: string; callId: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new UsageCursorError();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
    throw new UsageCursorError();
  }
  return { endedAt: parsed[0], callId: parsed[1] };
}

/**
 * Finished calls and meetings with their usage, newest first, `limit` at a time. `endedAfter` keeps the
 * calls that ended after a time; `cursor` continues below the last call of the previous page, so reading
 * page after page until `next` is null returns every call once, even while new calls finish. A call
 * written before usage was kept is listed with no items.
 */
export async function listUsage(store: Pick<Store, 'all'>, query: UsageQuery): Promise<UsagePage> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.endedAfter !== undefined) {
    where.push('ended_at > ?');
    params.push(query.endedAfter);
  }
  if (query.cursor !== undefined) {
    const after = decodeUsageCursor(query.cursor);
    where.push('(ended_at < ? or (ended_at = ? and id < ?))');
    params.push(after.endedAt, after.endedAt, after.callId);
  }
  const rows = await store.all<UsageRow>(
    `select c.id as call_id, c.started_at, c.ended_at, c.channel_id, c.meeting_id,
            u.capability, u.adapter_id, u.unit, u.amount
       from (select id, started_at, ended_at, channel_id, meeting_id from calls
              ${where.length === 0 ? '' : `where ${where.join(' and ')}`}
              order by ended_at desc, id desc limit ?) c
       left join call_usage u on u.call_id = c.id
      order by c.ended_at desc, c.id desc, u.capability, u.adapter_id, u.unit`,
    [...params, query.limit + 1],
  );
  const calls = new Map<string, CallUsage>();
  for (const row of rows) {
    let call = calls.get(row.call_id);
    if (call === undefined) {
      call = {
        callId: row.call_id,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        channelId: row.channel_id,
        meetingId: row.meeting_id,
        items: [],
      };
      calls.set(row.call_id, call);
    }
    if (isCapability(row.capability) && isUnit(row.unit) && row.adapter_id !== null && row.amount !== null) {
      call.items.push({ capability: row.capability, adapterId: row.adapter_id, unit: row.unit, amount: row.amount });
    }
  }
  const all = [...calls.values()];
  const page = all.slice(0, query.limit);
  const last = page.at(-1);
  return { calls: page, next: all.length > query.limit && last !== undefined ? encodeUsageCursor(last) : null };
}
