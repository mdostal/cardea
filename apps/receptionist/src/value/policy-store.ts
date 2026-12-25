// The install's value policy revisions and the outcomes they decide, in the registry database (`instance.db`)
// (s21-value-policy, PANT-3403, D117). Revisions are append-only, like the desk rules (D103): a new one is
// written only for an approved proposal whose base revision is still the active one, in one transaction with
// the check, so of two proposals made against the same revision the second is stale.
//
// The pair each outcome names is checked against the roles three times: when it is proposed, when it is
// applied, and when an item is decided. An outside item never gets an inside role: such a pair is refused
// when proposed or applied, and if one still reaches an item (the role was made inside afterwards), the
// item's own receptionist answers with its default assistant.
import { join } from 'node:path';
import { allowedAssistants } from '../assistants/model.js';
import { type AssistantsState, assistantsIn } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import {
  DEFAULT_VALUE_POLICY,
  type DecisionNote,
  dayAndWeek,
  decide,
  type ItemFacts,
  type PolicyDecision,
  type PolicyPair,
  type ValueOutcome,
  type ValuePolicy,
  valuePolicySchema,
} from './policy.js';
import type { ValueItemRef, ValueRating } from './types.js';

export interface ActiveValuePolicy {
  /** 0 while the shipped policy is in force. */
  revision: number;
  policy: ValuePolicy;
  /** When the active revision was approved (ISO), or null for the shipped policy. */
  approvedAt: string | null;
}

/** Why a proposal did not apply. `stale` and `invalid` map to the `approval_rejected` reasons. */
export class ValuePolicyError extends Error {
  constructor(
    readonly code: 'stale' | 'unknown_role' | 'inside_role' | 'assistant_not_allowed',
    message: string,
  ) {
    super(message);
    this.name = 'ValuePolicyError';
  }
}

/** Runs `fn` on the install's registry database, migrated, and closes it. */
export async function withRegistry<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

export async function active(store: Store): Promise<ActiveValuePolicy> {
  const row = await store.get<{ revision: number; policy_json: string; created_at: number }>(
    'select revision, policy_json, created_at from value_policy_revisions order by revision desc limit 1',
  );
  if (row === undefined) return { revision: 0, policy: DEFAULT_VALUE_POLICY, approvedAt: null };
  return {
    revision: Number(row.revision),
    policy: valuePolicySchema.parse(JSON.parse(row.policy_json)),
    approvedAt: new Date(Number(row.created_at)).toISOString(),
  };
}

/** What is wrong with one pair, or null when the role exists, serves outside and allows the assistant. */
export function pairProblem(
  pair: PolicyPair,
  roles: Pick<AssistantsState, 'pairings'>,
  what: string,
): { code: 'unknown_role' | 'inside_role' | 'assistant_not_allowed'; message: string } | null {
  const pairing = roles.pairings.find((p) => p.role === pair.role);
  if (pairing === undefined) {
    return { code: 'unknown_role', message: `${what} names ${pair.role}, which is no receptionist of this install.` };
  }
  if (pairing.audience === 'inside') {
    return {
      code: 'inside_role',
      message: `${what} names ${pair.role}, an inside role: it answers the team only, and an outside booking or thread never gets an inside role. Name an outside role.`,
    };
  }
  if (pair.assistant !== undefined && !allowedAssistants(pairing).includes(pair.assistant)) {
    return {
      code: 'assistant_not_allowed',
      message: `${what} names assistant ${pair.assistant}, which role ${pair.role} does not allow (it allows ${allowedAssistants(pairing).join(', ')}).`,
    };
  }
  return null;
}

function checkPairs(policy: ValuePolicy, roles: AssistantsState): void {
  for (const outcome of ['together', 'assistant'] as const) {
    const pair = policy.assign[outcome];
    if (pair === undefined) continue;
    const problem = pairProblem(pair, roles, `The ${outcome} pair`);
    if (problem !== null) throw new ValuePolicyError(problem.code, problem.message);
  }
}

function staleError(base: number, current: number): ValuePolicyError {
  return new ValuePolicyError(
    'stale',
    `This proposal was made against value policy revision ${base}, but revision ${current} is active now; nothing changed. Propose again from revision ${current}.`,
  );
}

/** The active revision of this install's value policy (the shipped one, revision 0, until one is approved). */
export function readValuePolicy(home: HomePath): Promise<ActiveValuePolicy> {
  return withRegistry(home, active);
}

/**
 * Checks a proposal against what is stored now: its base must be the active revision and every pair an
 * outside role with an assistant it allows. Throws ValuePolicyError; writes nothing.
 */
export function checkValueProposal(home: HomePath, baseRevision: number, policy: ValuePolicy): Promise<void> {
  const parsed = valuePolicySchema.parse(policy);
  return withRegistry(home, async (store) => {
    const current = await active(store);
    if (current.revision !== baseRevision) throw staleError(baseRevision, current.revision);
    checkPairs(parsed, await assistantsIn(home, store));
  });
}

/**
 * Applies an approved proposal: rechecks the base revision and the pairs, then writes the next revision, all
 * in one transaction. Throws ValuePolicyError, writing nothing, when either check fails.
 */
export function applyValuePolicy(
  home: HomePath,
  input: { baseRevision: number; policy: ValuePolicy; approvalId: string },
  now: () => number = () => Date.now(),
): Promise<ActiveValuePolicy> {
  const parsed = valuePolicySchema.parse(input.policy);
  return withRegistry(home, async (store) => {
    try {
      return await store.transaction(async (tx) => {
        const current = await active(tx);
        if (current.revision !== input.baseRevision) throw staleError(input.baseRevision, current.revision);
        checkPairs(parsed, await assistantsIn(home, tx));
        const revision = current.revision + 1;
        const at = now();
        await tx.run(
          'insert into value_policy_revisions (revision, policy_json, approval_id, created_at) values (?, ?, ?, ?)',
          [revision, JSON.stringify(parsed), input.approvalId, at],
        );
        return { revision, policy: parsed, approvedAt: new Date(at).toISOString() };
      });
    } catch (error) {
      // Another process wrote the same revision between our check and our insert.
      if (!(error instanceof ValuePolicyError) && /UNIQUE|PRIMARY KEY/i.test(String(error))) {
        throw staleError(input.baseRevision, input.baseRevision + 1);
      }
      throw error;
    }
  });
}

/** Why the pair was not the one the policy named, added to the decision's notes. */
export const PAIR_NOTES = ['pair_refused', 'no_outside_pair'] as const;
export type PairNote = (typeof PAIR_NOTES)[number];

export const PAIR_NOTE_TEXT: Record<PairNote, string> = {
  pair_refused:
    'The pair your policy names is not allowed for an outside item now; the receptionist it came in on answers with its default assistant.',
  no_outside_pair:
    'No outside role could take it (the receptionist it came in on is an inside role); it goes to you instead.',
};

/** A decision with its pair checked against the roles as they are now. */
export interface ResolvedDecision extends Omit<PolicyDecision, 'pair' | 'notes'> {
  /** The role and the assistant that would take it; null for `operator`, `decline_hold`, or no outside role. */
  pair: { role: string; assistant: string } | null;
  notes: Array<DecisionNote | PairNote>;
}

/**
 * Checks the decided pair against the roles at use time (S21.7). A pair the policy names that is not an
 * outside role allowing that assistant is refused: the item's own receptionist (`own`) answers with its
 * default assistant. With no pair named, the same default answers. If the item's own receptionist is
 * itself inside, nobody outside can take it, and it goes to the operator.
 */
export function resolveDecision(decision: PolicyDecision, own: string, roles: AssistantsState): ResolvedDecision {
  const { pair, notes, ...rest } = decision;
  if (decision.outcome !== 'together' && decision.outcome !== 'assistant') return { ...rest, pair: null, notes };
  const ownPairing = roles.pairings.find((p) => p.role === own);
  const fallback =
    ownPairing !== undefined && ownPairing.audience === 'outside'
      ? { role: own, assistant: ownPairing.defaultAssistant }
      : null;
  let chosen: { role: string; assistant: string } | null = fallback;
  const extra: PairNote[] = [];
  if (pair !== null) {
    if (pairProblem(pair, roles, 'pair') === null) {
      const pairing = roles.pairings.find((p) => p.role === pair.role);
      chosen = { role: pair.role, assistant: pair.assistant ?? pairing?.defaultAssistant ?? pair.role };
    } else {
      extra.push('pair_refused');
    }
  }
  if (chosen === null) {
    return { ...rest, outcome: 'operator', pair: null, notes: [...notes, ...extra, 'no_outside_pair'] };
  }
  return { ...rest, pair: chosen, notes: [...notes, ...extra] };
}

export interface StoredOutcome extends ResolvedDecision {
  slug: string;
  item: ValueItemRef;
  ratingVersion: number;
  policyRevision: number;
  score: number;
  day: string | null;
  week: string | null;
  decidedAt: string;
}

interface OutcomeRow {
  slug: string;
  item_kind: 'booking' | 'thread';
  channel_id: string;
  item_id: string;
  rating_version: number;
  policy_revision: number;
  score: number;
  outcome: ValueOutcome;
  decided_by: string;
  over_limit: number;
  waits: number;
  pair_json: string | null;
  notes_json: string;
  day: string | null;
  week: string | null;
  decided_at: number;
}

function outcomeOf(row: OutcomeRow): StoredOutcome {
  return {
    slug: row.slug,
    item: { kind: row.item_kind, channel: row.channel_id, id: row.item_id },
    ratingVersion: Number(row.rating_version),
    policyRevision: Number(row.policy_revision),
    score: Number(row.score),
    outcome: row.outcome,
    by: row.decided_by,
    overLimit: row.over_limit === 1,
    waits: row.waits === 1,
    pair: row.pair_json === null ? null : (JSON.parse(row.pair_json) as { role: string; assistant: string }),
    notes: JSON.parse(row.notes_json) as Array<DecisionNote | PairNote>,
    day: row.day,
    week: row.week,
    decidedAt: new Date(Number(row.decided_at)).toISOString(),
  };
}

const counted = "outcome in ('operator', 'together') and over_limit = 0";

/** Operator and together calls already counted on a day and in a week, other than this item. */
async function loadOf(store: Store, key: ItemKey, day: string, week: string): Promise<{ day: number; week: number }> {
  const not = 'not (slug = ? and item_kind = ? and channel_id = ? and item_id = ?)';
  const args = [key.slug, key.item.kind, key.item.channel, key.item.id];
  const d = await store.get<{ n: number }>(
    `select count(*) as n from value_outcomes where ${counted} and day = ? and ${not}`,
    [day, ...args],
  );
  const w = await store.get<{ n: number }>(
    `select count(*) as n from value_outcomes where ${counted} and week = ? and ${not}`,
    [week, ...args],
  );
  return { day: Number(d?.n ?? 0), week: Number(w?.n ?? 0) };
}

interface ItemKey {
  slug: string;
  item: ValueItemRef;
}

/** What is known about the item to decide: fixed values only (S21.6). */
export type DecideFacts = Omit<ItemFacts, 'load' | 'item'>;

/**
 * Decides one rated item under the active policy and stores the outcome, unless the same rating version was
 * already decided under the same revision. Its day's and week's load is counted from the outcomes stored for
 * every receptionist of the install, in one transaction, so two items cannot both take the last place.
 */
export function decideValueOutcome(
  home: HomePath,
  slug: string,
  rating: Pick<ValueRating, 'item' | 'version' | 'score' | 'thin' | 'hold' | 'kind'>,
  facts: DecideFacts,
  now: () => number = () => Date.now(),
): Promise<{ outcome: StoredOutcome; created: boolean }> {
  return withRegistry(home, async (store) => {
    const roles = await assistantsIn(home, store);
    return store.transaction(async (tx) => {
      const { revision, policy } = await active(tx);
      const key = { slug, item: rating.item };
      const previous = await tx.get<OutcomeRow>(
        'select * from value_outcomes where slug = ? and item_kind = ? and channel_id = ? and item_id = ?',
        [slug, rating.item.kind, rating.item.channel, rating.item.id],
      );
      if (
        previous !== undefined &&
        Number(previous.rating_version) === rating.version &&
        Number(previous.policy_revision) === revision
      ) {
        return { outcome: outcomeOf(previous), created: false };
      }
      const when = facts.at === null ? null : dayAndWeek(facts.at, policy.limits.zone);
      const load = when === null ? { day: 0, week: 0 } : await loadOf(tx, key, when.day, when.week);
      const decision = resolveDecision(decide(policy, rating, { ...facts, item: rating.item.kind, load }), slug, roles);
      const at = now();
      const row: OutcomeRow = {
        slug,
        item_kind: rating.item.kind,
        channel_id: rating.item.channel,
        item_id: rating.item.id,
        rating_version: rating.version,
        policy_revision: revision,
        score: rating.score,
        outcome: decision.outcome,
        decided_by: decision.by,
        over_limit: decision.overLimit ? 1 : 0,
        waits: decision.waits ? 1 : 0,
        pair_json: decision.pair === null ? null : JSON.stringify(decision.pair),
        notes_json: JSON.stringify(decision.notes),
        day: when?.day ?? null,
        week: when?.week ?? null,
        decided_at: at,
      };
      await tx.run(
        `insert into value_outcomes (slug, item_kind, channel_id, item_id, rating_version, policy_revision, score,
           outcome, decided_by, over_limit, waits, pair_json, notes_json, day, week, decided_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (slug, item_kind, channel_id, item_id) do update set
           rating_version = excluded.rating_version, policy_revision = excluded.policy_revision,
           score = excluded.score, outcome = excluded.outcome, decided_by = excluded.decided_by,
           over_limit = excluded.over_limit, waits = excluded.waits, pair_json = excluded.pair_json,
           notes_json = excluded.notes_json, day = excluded.day, week = excluded.week, decided_at = excluded.decided_at`,
        [
          row.slug,
          row.item_kind,
          row.channel_id,
          row.item_id,
          row.rating_version,
          row.policy_revision,
          row.score,
          row.outcome,
          row.decided_by,
          row.over_limit,
          row.waits,
          row.pair_json,
          row.notes_json,
          row.day,
          row.week,
          row.decided_at,
        ],
      );
      return { outcome: outcomeOf(row), created: true };
    });
  });
}

/** The stored outcome of one item, or null when none was decided yet. */
export function readValueOutcome(home: HomePath, slug: string, item: ValueItemRef): Promise<StoredOutcome | null> {
  return withRegistry(home, async (store) => {
    const row = await store.get<OutcomeRow>(
      'select * from value_outcomes where slug = ? and item_kind = ? and channel_id = ? and item_id = ?',
      [slug, item.kind, item.channel, item.id],
    );
    return row === undefined ? null : outcomeOf(row);
  });
}
