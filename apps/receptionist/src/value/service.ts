// Rating a booking or a mail thread (s21-value-rating, PANT-3402). Facts come from the brief (PANT-3324),
// the request and the contact's history, as structured values only: never memory text, never a reason a
// person wrote. The guest's own words are screened in code first: steering is dropped and flagged, claims
// are kept apart with 0 points, and only the rest goes to the one closed-kind classifier. A new fact (a
// brief that arrives late) adds a new version; the earlier one stays in the history.
import { createHash } from 'node:crypto';
import type { LlmAdapter } from '@cardea/conversation';
import type { RoleAudience } from '../assistants/model.js';
import { readBrief } from '../booking/brief.js';
import { openBookingStore, type StoredBooking } from '../booking/store.js';
import { askCrm, CRM_TIMEOUT_MS, type Crm, type CrmQuery } from '../contracts/crm.js';
import type { Store } from '../store/sqlite.js';
import { domainOf, isFreeMail } from '../triage/signals.js';
import { classifyRequestOutcome } from './kind.js';
import { type CrmFinding, type FoundFact, rate, type Scoring } from './rate.js';
import { screenText } from './steering.js';
import { clearKindTries, currentRating, readKindTries, type StoredRating, saveKindTries, saveRating } from './store.js';
import type { CrmRefusal, RequestKind, ValueClaim, ValueItemRef, ValueSource } from './types.js';

export interface ValueDeps {
  /** The model for the one closed-kind call; without it the kind is `unknown`. */
  llm?: LlmAdapter | undefined;
  /** The level the operator gave a contact (install contact levels), or null. */
  levelOf?: ((contactId: string) => Promise<string | null>) | undefined;
  /** Told about each new rating; the caller sends it to the operator's stream only. */
  onRated?: ((rating: StoredRating) => void) | undefined;
  now?: (() => Date) | undefined;
  kindTimeoutMs?: number | undefined;
  /** The operator's points and bands (s21-value-policy, D117); the shipped ones without it. */
  scoring?: Scoring | undefined;
  /** The receptionist's CRM (s21-crm-gigradar); without one, nothing is asked and nothing changes. */
  crm?: Crm | undefined;
  crmTimeoutMs?: number | undefined;
  /** The most the CRM moves the number, either way; the policy's `crm_suggestion` points without it. */
  crmCap?: number | undefined;
  /** A role of this install, to check a role or assistant the CRM names; undefined for no such role. */
  roleOf?: ((role: string) => Promise<{ audience: RoleAudience; assistants: string[] } | undefined>) | undefined;
}

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function addressFacts(address: string | null | undefined, ref: string): FoundFact[] {
  const domain = address ? domainOf(address) : '';
  if (!domain) return [{ fact: 'request_no_address', ref }];
  return [{ fact: isFreeMail(domain) ? 'request_free_mail' : 'request_work_domain', ref }];
}

interface HistoryKeys {
  contactId: string | null;
  address: string | null;
  /** The item itself, left out of its own history. */
  bookingId?: string;
}

async function historyFacts(db: Store, keys: HistoryKeys, deps: ValueDeps): Promise<FoundFact[]> {
  const facts: FoundFact[] = [];
  const { contactId, address } = keys;
  if (contactId) {
    const level = deps.levelOf ? await deps.levelOf(contactId).catch(() => null) : null;
    if (level) facts.push({ fact: 'history_contact_level', ref: `contact ${contactId}`, level });
    const calls = await db.all<{ outcome_kind: string; n: number }>(
      'SELECT outcome_kind, COUNT(*) AS n FROM calls WHERE contact_id=? GROUP BY outcome_kind',
      [contactId],
    );
    const forwarded = calls.find((c) => c.outcome_kind === 'forwarded')?.n ?? 0;
    const messages = calls.find((c) => c.outcome_kind === 'message_taken')?.n ?? 0;
    if (forwarded > 0) facts.push({ fact: 'history_forwarded_before', ref: `${forwarded} forwarded call(s)` });
    if (messages > 0) facts.push({ fact: 'history_message_taken_before', ref: `${messages} call(s) with a message` });
    const judged = await db.get<{ avg: number | null; n: number }>(
      'SELECT AVG(s.score) AS avg, COUNT(*) AS n FROM call_scores s JOIN calls c ON c.id=s.call_id WHERE c.contact_id=?',
      [contactId],
    );
    if (judged && judged.n > 0 && judged.avg !== null) {
      const avg = Math.round(judged.avg);
      if (avg >= 70) facts.push({ fact: 'history_judge_high', ref: `${judged.n} scored call(s), average ${avg}` });
      else if (avg < 40) facts.push({ fact: 'history_judge_low', ref: `${judged.n} scored call(s), average ${avg}` });
    }
  }
  const booked = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM booking_requests
      WHERE state='booked' AND id<>? AND ((? IS NOT NULL AND contact_id=?) OR (? IS NOT NULL AND lower(attendee_email)=lower(?)))`,
    [keys.bookingId ?? '', contactId, contactId, address, address],
  );
  if ((booked?.n ?? 0) > 0) facts.push({ fact: 'history_booked_before', ref: `${booked?.n} earlier booking(s)` });
  const optedOut = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM dispatch_outcomes o JOIN dispatch_items i ON i.id=o.item_id
      WHERE o.kind='opted_out' AND ((? IS NOT NULL AND i.contact_id=?) OR (? IS NOT NULL AND lower(i.address)=lower(?)))`,
    [contactId, contactId, address, address],
  );
  if ((optedOut?.n ?? 0) > 0) facts.push({ fact: 'history_opted_out', ref: 'an earlier outreach' });
  return facts;
}

/** Whether the scam screen suspects this sender (quarantine, a scam route, or a flagged outreach). */
async function suspected(db: Store, address: string | null, contactId: string | null): Promise<boolean> {
  if (address) {
    const hit = await db.get<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM quarantine WHERE state='quarantined' AND lower(sender_address)=lower(?))
            + (SELECT COUNT(*) FROM inbound_threads WHERE route='quarantine_scam' AND lower(sender_address)=lower(?)) AS n`,
      [address, address],
    );
    if ((hit?.n ?? 0) > 0) return true;
  }
  const flagged = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM dispatch_outcomes o JOIN dispatch_items i ON i.id=o.item_id
      WHERE o.kind='flagged_scam' AND ((? IS NOT NULL AND i.contact_id=?) OR (? IS NOT NULL AND lower(i.address)=lower(?)))`,
    [contactId, contactId, address, address],
  );
  return (flagged?.n ?? 0) > 0;
}

interface Gathered {
  item: ValueItemRef;
  /** What the CRM is told: the address, its company domain and the event type, nothing else. */
  query: CrmQuery;
  facts: FoundFact[];
  requestText: string;
  suspect: boolean;
  claimSource: ValueSource;
}

/** Model calls for one request text whose kind never came back, after which `unknown` is kept (PANT-3457). */
export const KIND_TRY_LIMIT = 4;
/** The wait after the first failed call; it doubles after each further one. */
export const KIND_RETRY_BASE_MS = 5 * 60 * 1000;

/**
 * The kind for this request text. An unchanged text keeps its kind, except an `unknown` that came from a
 * failed or missing model call: that is asked again once its wait is over, until `KIND_TRY_LIMIT` calls
 * have failed. An `unknown` the model itself answered is kept.
 */
async function kindFor(
  db: Store,
  item: ValueItemRef,
  text: string,
  requestHash: string,
  deps: ValueDeps,
  now: Date,
): Promise<RequestKind> {
  const previous = await currentRating(db, item);
  const tries = await readKindTries(db, item);
  if (previous && previous.requestHash === requestHash) {
    const owed = previous.kind === 'unknown' && tries !== null && tries.requestHash === requestHash;
    if (!owed) return previous.kind;
    const due = tries.failures < KIND_TRY_LIMIT && now.getTime() >= Date.parse(tries.nextTryAt);
    if (!due || deps.llm === undefined) return previous.kind;
  }
  const outcome = await classifyRequestOutcome(deps.llm, text, deps.kindTimeoutMs);
  if (outcome.answered) {
    if (tries) await clearKindTries(db, item);
    return outcome.kind;
  }
  const before = tries && tries.requestHash === requestHash ? tries.failures : 0;
  const failures = before + (outcome.called ? 1 : 0);
  const wait = outcome.called ? KIND_RETRY_BASE_MS * 2 ** (failures - 1) : 0;
  await saveKindTries(db, item, { requestHash, failures, nextTryAt: new Date(now.getTime() + wait).toISOString() });
  return outcome.kind;
}

/** The query for one address: lowercase, and no domain for a free mail service. */
function crmQuery(address: string | null | undefined, eventType: string | null): CrmQuery {
  const email = address?.trim().toLowerCase() || null;
  const domain = email ? domainOf(email) : '';
  return { email, domain: domain && !isFreeMail(domain) ? domain : null, eventType };
}

/**
 * Asks the CRM and checks what it named. Every item rated here is an outside item, so an inside role is
 * refused, and an assistant is kept only when the kept role allows it. Its notes are kept as data only.
 */
async function crmFinding(g: Gathered, deps: ValueDeps): Promise<CrmFinding | undefined> {
  const result = await askCrm(deps.crm, g.query, deps.crmTimeoutMs ?? CRM_TIMEOUT_MS);
  const ref = `CRM on ${refOf(g.item)}`;
  if (result.status === 'none') return undefined;
  if (result.status === 'no_answer') return { status: 'no_answer', ref };
  const a = result.answer;
  const refused: CrmRefusal[] = [];
  let role: string | null = null;
  let allowed: string[] = [];
  if (a.role) {
    const found = deps.roleOf ? await deps.roleOf(a.role).catch(() => null) : null;
    if (found === null) refused.push('no_role_check');
    else if (found === undefined) refused.push('unknown_role');
    else if (found.audience === 'inside') refused.push('inside_role');
    else {
      role = a.role;
      allowed = found.assistants;
    }
  }
  let assistant: string | null = null;
  if (a.assistant) {
    if (role === null) refused.push('assistant_without_role');
    else if (!allowed.includes(a.assistant)) refused.push('assistant_not_allowed');
    else assistant = a.assistant;
  }
  return {
    status: 'answered',
    ref,
    rating: a.rating,
    outcome: a.outcome ?? null,
    role,
    assistant,
    refused,
    notes: a.reasons,
    refs: a.refs,
  };
}

async function finish(db: Store, g: Gathered, deps: ValueDeps) {
  const screened = screenText(g.requestText);
  const requestHash = sha(screened.clean);
  const at = (deps.now ?? (() => new Date()))();
  const kind = await kindFor(db, g.item, screened.clean, requestHash, deps, at);
  const facts: FoundFact[] = [...g.facts];
  if (screened.clean.trim() !== '') facts.push({ fact: 'request_kind', ref: refOf(g.item), kind });
  const claims: ValueClaim[] = screened.claims.map((text) => ({ source: g.claimSource, text }));
  const crm = await crmFinding(g, deps);
  const computed = rate(
    {
      item: g.item,
      facts,
      claims,
      steering: screened.steering,
      suspect: g.suspect,
      kind,
      crm,
      crmCap: deps.crmCap,
    },
    deps.scoring,
  );
  const fingerprint = sha({ ...computed });
  const saved = await saveRating(db, { ...computed, ratedAt: at.toISOString() }, fingerprint, requestHash);
  if (saved.created) deps.onRated?.(saved.rating);
  return saved;
}

const refOf = (item: ValueItemRef) => (item.kind === 'booking' ? `booking ${item.id}` : `thread ${item.id}`);

/** Rate one booking request; null when there is no such booking. */
export async function rateBooking(db: Store, id: string, deps: ValueDeps = {}) {
  const b = await (await openBookingStore(db)).get(id);
  if (!b) return null;
  return rateBookingRecord(db, b, deps);
}

async function rateBookingRecord(db: Store, b: StoredBooking, deps: ValueDeps) {
  const item: ValueItemRef = { kind: 'booking', channel: '', id: b.id };
  const ref = refOf(item);
  const facts: FoundFact[] = [];
  const brief = await readBrief(db, b.id);
  if (brief) {
    const page = brief.public[0]?.source;
    facts.push(
      page ? { fact: 'brief_company_found', ref: page } : { fact: 'brief_no_company_found', ref: `brief of ${ref}` },
    );
  }
  facts.push(...addressFacts(b.attendeeEmail, ref));
  facts.push(
    ...(await historyFacts(db, { contactId: b.contactId, address: b.attendeeEmail ?? null, bookingId: b.id }, deps)),
  );
  const requestText = [b.title, b.note].filter((t): t is string => Boolean(t)).join('\n');
  const suspect = await suspected(db, b.attendeeEmail ?? null, b.contactId);
  const query = crmQuery(b.attendeeEmail, b.eventTypeId || null);
  return finish(db, { item, query, facts, requestText, suspect, claimSource: 'request' }, deps);
}

interface ThreadRow {
  channel_id: string;
  thread_id: string;
  sender_address: string;
  subject: string | null;
  preview: string;
  route: 'quarantine_scam' | 'rolodex_or_deflect' | 'request_context_first' | 'escalate_or_book';
  verified: number;
  seller: number;
  known_contact: number;
}

/** Rate one triaged inbound thread; null when there is no such thread. */
export async function rateThread(db: Store, channel: string, threadId: string, deps: ValueDeps = {}) {
  const t = await db.get<ThreadRow>('SELECT * FROM inbound_threads WHERE channel_id=? AND thread_id=?', [
    channel,
    threadId,
  ]);
  if (!t) return null;
  return rateThreadRow(db, t, deps);
}

async function rateThreadRow(db: Store, t: ThreadRow, deps: ValueDeps) {
  const item: ValueItemRef = { kind: 'thread', channel: t.channel_id, id: t.thread_id };
  const ref = refOf(item);
  const facts: FoundFact[] = [...addressFacts(t.sender_address, ref)];
  if (t.route === 'escalate_or_book') facts.push({ fact: 'request_route_escalate', ref });
  else if (t.route === 'request_context_first') facts.push({ fact: 'request_route_context_first', ref });
  else if (t.route === 'rolodex_or_deflect') facts.push({ fact: 'request_route_deflect', ref });
  if (t.seller === 1) facts.push({ fact: 'request_seller', ref });
  if (t.verified === 1) facts.push({ fact: 'request_verified_sender', ref });
  if (t.known_contact === 1) facts.push({ fact: 'history_known_contact', ref });
  facts.push(...(await historyFacts(db, { contactId: null, address: t.sender_address }, deps)));
  const quarantined = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quarantine WHERE channel_id=? AND thread_id=? AND state='quarantined'",
    [t.channel_id, t.thread_id],
  );
  const suspect =
    t.route === 'quarantine_scam' || (quarantined?.n ?? 0) > 0 || (await suspected(db, t.sender_address, null));
  const requestText = [t.subject, t.preview].filter((x): x is string => Boolean(x)).join('\n');
  const query = crmQuery(t.sender_address, null);
  return finish(db, { item, query, facts, requestText, suspect, claimSource: 'request' }, deps);
}

const SWEEP_LIMIT = 50;

/**
 * Rate what is new: upcoming bookings and threads triaged in the last 30 days. A rating whose facts are
 * unchanged is kept as it is, so a sweep only adds a version when something new is known.
 */
export async function sweepValue(db: Store, deps: ValueDeps = {}): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const store = await openBookingStore(db);
  const ids = await db.all<{ id: string }>(
    `SELECT id FROM booking_requests
      WHERE state IN ('requested','booking','booked','link_sent') AND slot_start > ?
      ORDER BY created_at DESC LIMIT ?`,
    [now.toISOString(), SWEEP_LIMIT],
  );
  let added = 0;
  for (const { id } of ids) {
    const b = await store.get(id);
    if (b && (await rateBookingRecord(db, b, deps)).created) added++;
  }
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000).toISOString();
  const threads = await db.all<ThreadRow>(
    'SELECT * FROM inbound_threads WHERE triaged_at > ? ORDER BY triaged_at DESC LIMIT ?',
    [since, SWEEP_LIMIT],
  );
  for (const t of threads) if ((await rateThreadRow(db, t, deps)).created) added++;
  return added;
}
