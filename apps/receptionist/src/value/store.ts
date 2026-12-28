// The value ratings' own store (s21-value-rating): one row per version, newest is current.
import type { Store } from '../store/sqlite.js';
import type {
  RequestKind,
  ValueBand,
  ValueClaim,
  ValueHold,
  ValueItemKind,
  ValueItemRef,
  ValueRating,
  ValueReason,
  ValueRedFlag,
  ValueSource,
} from './types.js';

interface Row {
  item_kind: ValueItemKind;
  channel_id: string;
  item_id: string;
  version: number;
  score: number;
  band: ValueBand;
  thin: number;
  hold: ValueHold | null;
  kind: RequestKind;
  reasons_json: string;
  claims_json: string;
  red_flags_json: string;
  sources_json: string;
  fingerprint: string;
  request_hash: string;
  rated_at: string;
}

export interface StoredRating extends ValueRating {
  fingerprint: string;
  requestHash: string;
}

function fromRow(r: Row): StoredRating {
  return {
    item: { kind: r.item_kind, channel: r.channel_id, id: r.item_id },
    version: r.version,
    score: r.score,
    band: r.band,
    thin: r.thin === 1,
    hold: r.hold,
    kind: r.kind,
    reasons: JSON.parse(r.reasons_json) as ValueReason[],
    claims: JSON.parse(r.claims_json) as ValueClaim[],
    redFlags: JSON.parse(r.red_flags_json) as ValueRedFlag[],
    sources: JSON.parse(r.sources_json) as ValueSource[],
    ratedAt: r.rated_at,
    fingerprint: r.fingerprint,
    requestHash: r.request_hash,
  };
}

const KEY = 'item_kind=? AND channel_id=? AND item_id=?';
const keyArgs = (item: ValueItemRef) => [item.kind, item.channel, item.id];

/** The current rating of one item, or null. */
export async function currentRating(db: Store, item: ValueItemRef): Promise<StoredRating | null> {
  const row = await db.get<Row>(
    `SELECT * FROM value_ratings WHERE ${KEY} ORDER BY version DESC LIMIT 1`,
    keyArgs(item),
  );
  return row ? fromRow(row) : null;
}

/** Every rating of one item, newest first. */
export async function ratingHistory(db: Store, item: ValueItemRef): Promise<StoredRating[]> {
  const rows = await db.all<Row>(`SELECT * FROM value_ratings WHERE ${KEY} ORDER BY version DESC`, keyArgs(item));
  return rows.map(fromRow);
}

/** The current rating of each item, newest rated first. */
export async function listRatings(
  db: Store,
  filter: { kind?: ValueItemKind | undefined; band?: ValueBand | undefined; limit?: number | undefined } = {},
): Promise<StoredRating[]> {
  const rows = await db.all<Row>(
    `SELECT v.* FROM value_ratings v
       WHERE v.version = (SELECT MAX(version) FROM value_ratings w
                           WHERE w.item_kind=v.item_kind AND w.channel_id=v.channel_id AND w.item_id=v.item_id)
         AND (? IS NULL OR v.item_kind = ?) AND (? IS NULL OR v.band = ?)
       ORDER BY v.rated_at DESC, v.item_id ASC LIMIT ?`,
    [filter.kind ?? null, filter.kind ?? null, filter.band ?? null, filter.band ?? null, filter.limit ?? 50],
  );
  return rows.map(fromRow);
}

/**
 * Add the next version unless the current one was worked out from the same facts. Returns the stored
 * rating and whether it is new.
 */
export async function saveRating(
  db: Store,
  rating: Omit<ValueRating, 'version'>,
  fingerprint: string,
  requestHash: string,
): Promise<{ rating: StoredRating; created: boolean }> {
  return db.transaction(async (tx) => {
    const current = await currentRating(tx, rating.item);
    if (current && current.fingerprint === fingerprint) return { rating: current, created: false };
    const version = (current?.version ?? 0) + 1;
    await tx.run(
      `INSERT INTO value_ratings (item_kind, channel_id, item_id, version, score, band, thin, hold, kind,
         reasons_json, claims_json, red_flags_json, sources_json, fingerprint, request_hash, rated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        rating.item.kind,
        rating.item.channel,
        rating.item.id,
        version,
        rating.score,
        rating.band,
        rating.thin ? 1 : 0,
        rating.hold,
        rating.kind,
        JSON.stringify(rating.reasons),
        JSON.stringify(rating.claims),
        JSON.stringify(rating.redFlags),
        JSON.stringify(rating.sources),
        fingerprint,
        requestHash,
        rating.ratedAt,
      ],
    );
    const saved = await currentRating(tx, rating.item);
    if (!saved) throw new Error('Failed to save the value rating.');
    return { rating: saved, created: true };
  });
}

/** A kind still owed for one item (PANT-3457): failed model calls for this request text, and the next try. */
export interface KindTries {
  requestHash: string;
  failures: number;
  nextTryAt: string;
}

export async function readKindTries(db: Store, item: ValueItemRef): Promise<KindTries | null> {
  const row = await db.get<{ request_hash: string; failures: number; next_try_at: string }>(
    `SELECT request_hash, failures, next_try_at FROM value_kind_tries WHERE ${KEY}`,
    keyArgs(item),
  );
  return row ? { requestHash: row.request_hash, failures: row.failures, nextTryAt: row.next_try_at } : null;
}

export async function saveKindTries(db: Store, item: ValueItemRef, tries: KindTries): Promise<void> {
  await db.run(
    `INSERT INTO value_kind_tries (item_kind, channel_id, item_id, request_hash, failures, next_try_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(item_kind, channel_id, item_id)
     DO UPDATE SET request_hash=excluded.request_hash, failures=excluded.failures, next_try_at=excluded.next_try_at`,
    [...keyArgs(item), tries.requestHash, tries.failures, tries.nextTryAt],
  );
}

export async function clearKindTries(db: Store, item: ValueItemRef): Promise<void> {
  await db.run(`DELETE FROM value_kind_tries WHERE ${KEY}`, keyArgs(item));
}
