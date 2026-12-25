// The operator's answer to each value outcome (s21-suggest-confirm, PANT-3404, D117). Every outcome the policy
// decides for a rated item becomes a suggestion in the registry (`value_suggestions`). Under the default
// setting (`confirm: operator_calls`) an assistant outcome that does not wait is assigned at once; an operator
// call, a together call (when that band is on), and anything that waits (a thin rating, a limit, a block) is
// pending until the operator confirms, changes or drops it. Under `confirm: every` every assignment waits.
//
// What is never done silently: a re-rating that would change an assignment a person confirmed or changed
// becomes a new pending suggestion; the confirmed one stays in force until that is answered. An unanswered
// suggestion leaves the item on the path it would take without this epic: the receptionist it came in on, with
// the assistant it would pick (decision 3). The scam hold (`decline_hold`) is no assignment: it makes no
// suggestion and drops a pending one, and the hold for approval (D95, D113) is unchanged.
//
// Only ids, enums and numbers are stored here; the item's id is shown to API and MCP clients as untrusted data.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeMeetingAssistant } from '../assistants/meeting.js';
import { allowedAssistants } from '../assistants/model.js';
import { assistantsIn } from '../assistants/store.js';
import { openBookingStore } from '../booking/store.js';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import { INSTANCE_DB } from '../store/system-store.js';
import { type AutonomyLevel, levelIn } from './autonomy.js';
import { POLICY_OUTCOMES, type PolicyOutcome, type ValueOutcome } from './policy.js';
import { pairProblem, type StoredOutcome, withRegistry } from './policy-store.js';
import type { RequestKind, ValueItemRef } from './types.js';

export const SUGGESTION_STATES = ['pending', 'auto', 'confirmed', 'changed', 'dropped', 'superseded'] as const;
export type SuggestionState = (typeof SUGGESTION_STATES)[number];

/** The states that put an assignment in force. */
const ASSIGNED: readonly SuggestionState[] = ['auto', 'confirmed', 'changed'];

export type Pair = { role: string; assistant: string };

export interface Suggestion {
  id: string;
  slug: string;
  item: ValueItemRef;
  kind: RequestKind;
  ratingVersion: number;
  policyRevision: number;
  score: number;
  proposed: ValueOutcome;
  proposedPair: Pair | null;
  waits: boolean;
  state: SuggestionState;
  /**
   * True for an operator or together call assigned at once under `assign_and_tell` (s21-autonomy-ladder): the
   * operator was told, and can still change or drop it until the call starts.
   */
  told: boolean;
  assigned: ValueOutcome | null;
  assignedPair: Pair | null;
  createdAt: string;
  answeredAt: string | null;
}

/** What is in force for an item: the outcome and pair a person confirmed or changed, or one assigned at once. */
export interface Assignment {
  suggestion: string;
  outcome: ValueOutcome;
  pair: Pair | null;
  state: 'auto' | 'confirmed' | 'changed';
}

/** Why an answer did not apply. */
export class SuggestionError extends Error {
  constructor(
    readonly code: 'not_found' | 'answered' | 'unknown_role' | 'inside_role' | 'assistant_not_allowed' | 'no_pair',
    message: string,
  ) {
    super(message);
    this.name = 'SuggestionError';
  }
}

interface Row {
  id: string;
  slug: string;
  item_kind: 'booking' | 'thread';
  channel_id: string;
  item_id: string;
  request_kind: string;
  rating_version: number;
  policy_revision: number;
  score: number;
  proposed: ValueOutcome;
  proposed_pair_json: string | null;
  waits: number;
  state: SuggestionState;
  told: number;
  assigned: ValueOutcome | null;
  assigned_pair_json: string | null;
  created_at: number;
  answered_at: number | null;
}

const pairOf = (json: string | null): Pair | null => (json === null ? null : (JSON.parse(json) as Pair));
const samePair = (a: Pair | null, b: Pair | null) =>
  (a === null && b === null) || (a !== null && b !== null && a.role === b.role && a.assistant === b.assistant);

function suggestionOf(row: Row): Suggestion {
  return {
    id: row.id,
    slug: row.slug,
    item: { kind: row.item_kind, channel: row.channel_id, id: row.item_id },
    kind: row.request_kind as RequestKind,
    ratingVersion: Number(row.rating_version),
    policyRevision: Number(row.policy_revision),
    score: Number(row.score),
    proposed: row.proposed,
    proposedPair: pairOf(row.proposed_pair_json),
    waits: row.waits === 1,
    state: row.state,
    told: row.told === 1,
    assigned: row.assigned,
    assignedPair: pairOf(row.assigned_pair_json),
    createdAt: new Date(Number(row.created_at)).toISOString(),
    answeredAt: row.answered_at === null ? null : new Date(Number(row.answered_at)).toISOString(),
  };
}

const itemWhere = 'slug = ? and item_kind = ? and channel_id = ? and item_id = ?';
const itemArgs = (slug: string, item: ValueItemRef) => [slug, item.kind, item.channel, item.id];

async function assignedRow(store: Store, slug: string, item: ValueItemRef): Promise<Row | undefined> {
  return store.get<Row>(
    `select * from value_suggestions where ${itemWhere} and state in ('auto', 'confirmed', 'changed')
     order by answered_at desc, created_at desc limit 1`,
    itemArgs(slug, item),
  );
}

/**
 * Whether an outcome is assigned without asking at this autonomy level (s21-autonomy-ladder): never at
 * `suggest`, never for anything that waits (a thin rating, a limit, a block) and never for a scam hold; an
 * assistant call at the default and above; an operator or together call only at `assign_and_tell`.
 */
export function assignsAtOnce(
  level: AutonomyLevel,
  outcome: Pick<StoredOutcome, 'outcome' | 'waits'>,
  prior: Assignment | null,
): boolean {
  if (level === 'suggest' || outcome.waits || outcome.outcome === 'decline_hold') return false;
  if (outcome.outcome !== 'assistant' && level !== 'assign_and_tell') return false;
  // An assignment a person made is never replaced silently.
  return prior === null || prior.state === 'auto';
}

export interface SuggestResult {
  /** The suggestion written, or null when nothing changed. */
  suggestion: Suggestion | null;
  /** True for a new pending suggestion: it goes to the operator (push kind `approval`, id only). */
  ask: boolean;
  /**
   * True for an operator or together call assigned at once under `assign_and_tell`: the operator is told
   * (push kind `booking`, id only) and can change or drop it until the call starts.
   */
  tell: boolean;
}

/**
 * Turns one newly decided outcome into a suggestion. Nothing is written when it proposes what is in force or
 * already pending for the item. An older pending suggestion is superseded by the new one.
 */
export function suggestFor(
  home: HomePath,
  outcome: StoredOutcome,
  kind: RequestKind,
  now: () => number = () => Date.now(),
): Promise<SuggestResult> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const level = await levelIn(tx, outcome.slug, kind);
      const prior = await assignedRow(tx, outcome.slug, outcome.item);
      const pending = await tx.get<Row>(
        `select * from value_suggestions where ${itemWhere} and state = 'pending' order by created_at desc limit 1`,
        itemArgs(outcome.slug, outcome.item),
      );
      const at = now();
      if (outcome.outcome === 'decline_hold') {
        if (pending !== undefined) {
          await tx.run(`update value_suggestions set state = 'superseded', answered_at = ? where id = ?`, [
            at,
            pending.id,
          ]);
        }
        return { suggestion: null, ask: false, tell: false };
      }
      const proposes = (
        row: Row | undefined,
        outcomeOf: (r: Row) => ValueOutcome | null,
        pairOfRow: (r: Row) => Pair | null,
      ) => row !== undefined && outcomeOf(row) === outcome.outcome && samePair(pairOfRow(row), outcome.pair);
      if (
        proposes(
          prior,
          (r) => r.assigned,
          (r) => pairOf(r.assigned_pair_json),
        ) &&
        pending === undefined
      ) {
        return { suggestion: null, ask: false, tell: false };
      }
      if (
        proposes(
          pending,
          (r) => r.proposed,
          (r) => pairOf(r.proposed_pair_json),
        )
      ) {
        return { suggestion: null, ask: false, tell: false };
      }
      if (pending !== undefined) {
        await tx.run(`update value_suggestions set state = 'superseded', answered_at = ? where id = ?`, [
          at,
          pending.id,
        ]);
      }
      // A new proposal equal to what is in force only drops the pending change.
      if (
        proposes(
          prior,
          (r) => r.assigned,
          (r) => pairOf(r.assigned_pair_json),
        )
      ) {
        return { suggestion: null, ask: false, tell: false };
      }
      const auto = assignsAtOnce(level, outcome, prior === undefined ? null : assignmentOf(prior));
      const told = auto && outcome.outcome !== 'assistant';
      const pairJson = outcome.pair === null ? null : JSON.stringify(outcome.pair);
      const row: Row = {
        id: `vs_${randomBytes(12).toString('hex')}`,
        slug: outcome.slug,
        item_kind: outcome.item.kind,
        channel_id: outcome.item.channel,
        item_id: outcome.item.id,
        request_kind: kind,
        rating_version: outcome.ratingVersion,
        policy_revision: outcome.policyRevision,
        score: outcome.score,
        proposed: outcome.outcome,
        proposed_pair_json: pairJson,
        waits: outcome.waits ? 1 : 0,
        state: auto ? 'auto' : 'pending',
        told: told ? 1 : 0,
        assigned: auto ? outcome.outcome : null,
        assigned_pair_json: auto ? pairJson : null,
        created_at: at,
        answered_at: auto ? at : null,
      };
      await tx.run(
        `insert into value_suggestions (id, slug, item_kind, channel_id, item_id, request_kind, rating_version,
           policy_revision, score, proposed, proposed_pair_json, waits, state, assigned, assigned_pair_json,
           created_at, answered_at, told)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.slug,
          row.item_kind,
          row.channel_id,
          row.item_id,
          row.request_kind,
          row.rating_version,
          row.policy_revision,
          row.score,
          row.proposed,
          row.proposed_pair_json,
          row.waits,
          row.state,
          row.assigned,
          row.assigned_pair_json,
          row.created_at,
          row.answered_at,
          row.told,
        ],
      );
      return { suggestion: suggestionOf(row), ask: !auto, tell: told };
    }),
  );
}

function assignmentOf(row: Row): Assignment | null {
  if (!ASSIGNED.includes(row.state) || row.assigned === null) return null;
  return {
    suggestion: row.id,
    outcome: row.assigned,
    pair: pairOf(row.assigned_pair_json),
    state: row.state as Assignment['state'],
  };
}

export const SUGGESTIONS_LIMIT = 200;

/** One receptionist's suggestions, newest first; pending ones by default. */
export function listSuggestions(
  home: HomePath,
  slug: string,
  opts: { state?: SuggestionState | 'all'; limit?: number } = {},
): Promise<Suggestion[]> {
  const state = opts.state ?? 'pending';
  const limit = Math.min(opts.limit ?? 50, SUGGESTIONS_LIMIT);
  return withRegistry(home, async (store) => {
    const rows =
      state === 'all'
        ? await store.all<Row>('select * from value_suggestions where slug = ? order by created_at desc limit ?', [
            slug,
            limit,
          ])
        : await store.all<Row>(
            'select * from value_suggestions where slug = ? and state = ? order by created_at desc limit ?',
            [slug, state, limit],
          );
    return rows.map(suggestionOf);
  });
}

/** One suggestion of a receptionist, or null. */
export function readSuggestion(home: HomePath, slug: string, id: string): Promise<Suggestion | null> {
  return withRegistry(home, async (store) => {
    const row = await store.get<Row>('select * from value_suggestions where id = ? and slug = ?', [id, slug]);
    return row === undefined ? null : suggestionOf(row);
  });
}

/** What is in force for an item, or null: the item then runs on its earlier path. */
export function assignmentFor(home: HomePath, slug: string, item: ValueItemRef): Promise<Assignment | null> {
  return withRegistry(home, async (store) => {
    const row = await assignedRow(store, slug, item);
    return row === undefined ? null : assignmentOf(row);
  });
}

export type Answer =
  | { kind: 'confirm' }
  | { kind: 'drop' }
  | { kind: 'change'; outcome: PolicyOutcome; role?: string; assistant?: string };

/**
 * The operator's answer to one pending suggestion, or to one assigned at once with a notice under
 * `assign_and_tell` (until the call starts: the caller passes `started` when it has). A change names another outcome and, for together or
 * assistant, may name the role and assistant; both are checked like a policy pair (an outside role that allows
 * that assistant), and the role's default assistant answers when none is named. Throws SuggestionError.
 */
export function answerSuggestion(
  home: HomePath,
  slug: string,
  id: string,
  answer: Answer,
  now: () => number = () => Date.now(),
  opts: { started?: boolean } = {},
): Promise<{ suggestion: Suggestion; assignment: Assignment | null }> {
  return withRegistry(home, async (store) => {
    const roles = await assistantsIn(home, store);
    return store.transaction(async (tx) => {
      const row = await tx.get<Row>('select * from value_suggestions where id = ? and slug = ?', [id, slug]);
      if (row === undefined) throw new SuggestionError('not_found', `No suggestion ${id} for ${slug}.`);
      const told = row.state === 'auto' && row.told === 1;
      if (told && opts.started === true) {
        throw new SuggestionError(
          'answered',
          `Suggestion ${id} was assigned with a notice and its call has started; nothing changed.`,
        );
      }
      if (row.state !== 'pending' && !told) {
        throw new SuggestionError(
          'answered',
          `Suggestion ${id} is ${row.state}, not pending; nothing changed. List the pending ones and answer the newest.`,
        );
      }
      let state: SuggestionState;
      let assigned: ValueOutcome | null = null;
      let pair: Pair | null = null;
      if (answer.kind === 'drop') {
        state = 'dropped';
      } else if (answer.kind === 'confirm') {
        state = 'confirmed';
        assigned = row.proposed;
        pair = pairOf(row.proposed_pair_json);
      } else {
        state = 'changed';
        assigned = answer.outcome;
        pair = answer.outcome === 'operator' ? null : changedPair(row, answer, roles);
      }
      const at = now();
      await tx.run(
        'update value_suggestions set state = ?, assigned = ?, assigned_pair_json = ?, answered_at = ? where id = ?',
        [state, assigned, pair === null ? null : JSON.stringify(pair), at, id],
      );
      const updated = {
        ...row,
        state,
        assigned,
        assigned_pair_json: pair === null ? null : JSON.stringify(pair),
        answered_at: at,
      };
      // A drop leaves what was in force before; an answer that assigns replaces it.
      const item = { kind: row.item_kind, channel: row.channel_id, id: row.item_id };
      const inForce = state === 'dropped' ? await assignedRow(tx, slug, item) : updated;
      return { suggestion: suggestionOf(updated), assignment: inForce === undefined ? null : assignmentOf(inForce) };
    });
  });
}

function changedPair(
  row: Row,
  answer: Extract<Answer, { kind: 'change' }>,
  roles: Awaited<ReturnType<typeof assistantsIn>>,
): Pair {
  const role = answer.role ?? pairOf(row.proposed_pair_json)?.role ?? row.slug;
  const problem = pairProblem(
    answer.assistant === undefined ? { role } : { role, assistant: answer.assistant },
    roles,
    'The change',
  );
  if (problem !== null) throw new SuggestionError(problem.code, problem.message);
  const pairing = roles.pairings.find((p) => p.role === role);
  if (pairing === undefined) throw new SuggestionError('no_pair', `No outside role ${role}.`);
  const assistant = answer.assistant ?? pairing.defaultAssistant;
  if (!allowedAssistants(pairing).includes(assistant)) {
    throw new SuggestionError('assistant_not_allowed', `Role ${role} does not allow assistant ${assistant}.`);
  }
  return { role, assistant };
}

export interface SuggestionCount {
  kind: string;
  confirmed: number;
  changed: number;
  dropped: number;
}

/** Confirmations, changes and drops per request kind, for s21-autonomy-ladder. */
export function suggestionCounts(home: HomePath, slug: string): Promise<SuggestionCount[]> {
  return withRegistry(home, async (store) => {
    const rows = await store.all<{ request_kind: string; confirmed: number; changed: number; dropped: number }>(
      `select request_kind,
         sum(case when state = 'confirmed' then 1 else 0 end) as confirmed,
         sum(case when state = 'changed' then 1 else 0 end) as changed,
         sum(case when state = 'dropped' then 1 else 0 end) as dropped
       from value_suggestions where slug = ? and state in ('confirmed', 'changed', 'dropped')
       group by request_kind order by request_kind`,
      [slug],
    );
    return rows.map((r) => ({
      kind: r.request_kind,
      confirmed: Number(r.confirmed),
      changed: Number(r.changed),
      dropped: Number(r.dropped),
    }));
  });
}

/** Whether `POLICY_OUTCOMES` names it: a change never assigns the scam hold. */
export const isPolicyOutcome = (value: string): value is PolicyOutcome =>
  (POLICY_OUTCOMES as readonly string[]).includes(value);

/**
 * Applies what is in force for a booking to its meetings in the receptionist's own file (S21.11): an assistant
 * or together outcome whose role is this receptionist names the pair's assistant for each meeting of the
 * booking. Returns the meetings changed. A pair on another receptionist, and an operator outcome, change no
 * meeting yet: moving a meeting to another receptionist and the operator joining in its place are not built
 * (recorded in `docs/live-checks.yaml`); the assignment is still stored and shown.
 */
export async function applyToMeetings(
  db: Store,
  slug: string,
  bookingId: string,
  assignment: Assignment,
): Promise<string[]> {
  if (assignment.pair === null || assignment.pair.role !== slug) return [];
  const booking = await (await openBookingStore(db)).get(bookingId);
  if (booking?.providerBookingId == null) return [];
  const meetings = await db.all<{ id: string }>('select id from meetings where event_uid = ?', [
    booking.providerBookingId,
  ]);
  const changed: string[] = [];
  for (const m of meetings) {
    if (await writeMeetingAssistant(db, m.id, assignment.pair.assistant)) changed.push(m.id);
  }
  return changed;
}

/** The booking a meeting came from, by its calendar event id, or undefined. */
export async function bookingOfEvent(db: Store, eventUid: string): Promise<string | undefined> {
  const row = await db.get<{ id: string }>(
    `select id from booking_requests where provider_booking_id = ? and state = 'booked' limit 1`,
    [eventUid],
  );
  return row?.id;
}

/**
 * Applies what is in force for the booking behind one calendar event to its meetings, when the registry
 * holds an assignment for it. Nothing in force (no suggestion, or one nobody answered) changes nothing.
 */
export async function applyBookingAssignment(home: HomePath, slug: string, db: Store, eventUid: string): Promise<void> {
  const bookingId = await bookingOfEvent(db, eventUid);
  if (bookingId === undefined) return;
  if (!existsSync(join(home, INSTANCE_DB))) return;
  const assignment = await assignmentForBooking(home, slug, bookingId);
  if (assignment !== null) await applyToMeetings(db, slug, bookingId, assignment);
}

/** What is in force for a booking, whatever connection rated it. */
export function assignmentForBooking(home: HomePath, slug: string, bookingId: string): Promise<Assignment | null> {
  return withRegistry(home, async (store) => {
    const row = await store.get<Row>(
      `select * from value_suggestions where slug = ? and item_kind = 'booking' and item_id = ?
         and state in ('auto', 'confirmed', 'changed')
       order by answered_at desc, created_at desc limit 1`,
      [slug, bookingId],
    );
    return row === undefined ? null : assignmentOf(row);
  });
}
