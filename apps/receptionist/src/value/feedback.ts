// Feedback from outcomes to the value policy (s21-value-feedback, PANT-3407, D106, D117).
//
// The operator marks a rated item "worth it: yes or no" after its call. When a pattern holds over enough
// marks of one kind of request, this step proposes a per-kind rule that moves the operator's threshold for
// that kind, with how many past items would have moved, replayed on a copy of the policy. It only ever
// proposes: the proposal is a pending `value.policy.apply` approval, and a person accepts it at the terminal
// or, signed in, in the browser. A value policy change is never `auto`, whatever the improvement loop's
// `improve.auto.<kind>` settings say, because it decides who a guest meets. The receptionist never changes
// the policy itself.
//
// Pure code over fixed values: the outcome, the number, the request kind, the source and the event type.
// No model and no guest text reaches a proposal, so a guest cannot write one.
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import { factsOf } from './outcomes.js';
import {
  decide,
  POLICY_RULES_MAX,
  type PolicyOutcome,
  type PolicyRule,
  type PolicySource,
  type ValueOutcome,
  type ValuePolicy,
  valuePolicySchema,
} from './policy.js';
import { type StoredOutcome, withRegistry } from './policy-store.js';
import { listRatings } from './store.js';
import { REQUEST_KINDS, type RequestKind, type ValueItemRef } from './types.js';

/** How many marks of one kind, all pointing the same way, make a pattern. */
export const FEEDBACK_MIN = 3;
/** How many current ratings of each receptionist the replay reads. */
const REPLAY_LIMIT = 500;

export interface FeedbackMark {
  slug: string;
  item: ValueItemRef;
  worthIt: boolean;
  /** The outcome, number and kind the item had when it was marked. */
  outcome: ValueOutcome;
  score: number;
  kind: RequestKind;
  source: PolicySource;
  eventType: string;
  ratingVersion: number;
  policyRevision: number;
  markedAt: string;
}

interface MarkRow {
  slug: string;
  item_kind: 'booking' | 'thread';
  channel_id: string;
  item_id: string;
  worth_it: number;
  outcome: ValueOutcome;
  score: number;
  kind: RequestKind;
  source: PolicySource;
  event_type: string;
  rating_version: number;
  policy_revision: number;
  marked_at: number;
}

function markOf(row: MarkRow): FeedbackMark {
  return {
    slug: row.slug,
    item: { kind: row.item_kind, channel: row.channel_id, id: row.item_id },
    worthIt: row.worth_it === 1,
    outcome: row.outcome,
    score: Number(row.score),
    kind: row.kind,
    source: row.source,
    eventType: row.event_type,
    ratingVersion: Number(row.rating_version),
    policyRevision: Number(row.policy_revision),
    markedAt: new Date(Number(row.marked_at)).toISOString(),
  };
}

/**
 * Stores the operator's mark on one decided item, replacing an earlier mark of the same item. The outcome,
 * number and revision come from the stored outcome; the kind, source and event type from the item itself.
 */
export function markWorthIt(
  home: HomePath,
  input: {
    outcome: StoredOutcome;
    worthIt: boolean;
    kind: RequestKind;
    source: PolicySource;
    eventType: string;
  },
  now: () => number = () => Date.now(),
): Promise<FeedbackMark> {
  const o = input.outcome;
  const row: MarkRow = {
    slug: o.slug,
    item_kind: o.item.kind,
    channel_id: o.item.channel,
    item_id: o.item.id,
    worth_it: input.worthIt ? 1 : 0,
    outcome: o.outcome,
    score: o.score,
    kind: input.kind,
    source: input.source,
    event_type: input.eventType,
    rating_version: o.ratingVersion,
    policy_revision: o.policyRevision,
    marked_at: now(),
  };
  return withRegistry(home, async (store) => {
    await store.run(
      `insert into value_feedback (slug, item_kind, channel_id, item_id, worth_it, outcome, score, kind, source,
         event_type, rating_version, policy_revision, marked_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (slug, item_kind, channel_id, item_id) do update set
         worth_it = excluded.worth_it, outcome = excluded.outcome, score = excluded.score, kind = excluded.kind,
         source = excluded.source, event_type = excluded.event_type, rating_version = excluded.rating_version,
         policy_revision = excluded.policy_revision, marked_at = excluded.marked_at`,
      [
        row.slug,
        row.item_kind,
        row.channel_id,
        row.item_id,
        row.worth_it,
        row.outcome,
        row.score,
        row.kind,
        row.source,
        row.event_type,
        row.rating_version,
        row.policy_revision,
        row.marked_at,
      ],
    );
    return markOf(row);
  });
}

/** The mark on one item, or null. */
export function readMark(home: HomePath, slug: string, item: ValueItemRef): Promise<FeedbackMark | null> {
  return withRegistry(home, async (store) => {
    const row = await store.get<MarkRow>(
      'select * from value_feedback where slug = ? and item_kind = ? and channel_id = ? and item_id = ?',
      [slug, item.kind, item.channel, item.id],
    );
    return row === undefined ? null : markOf(row);
  });
}

/** Every mark of the install, oldest first. */
export function listMarks(home: HomePath): Promise<FeedbackMark[]> {
  return withRegistry(home, async (store) =>
    (await store.all<MarkRow>('select * from value_feedback order by marked_at asc, item_id asc')).map(markOf),
  );
}

/** One change a pattern of marks asks for: the operator's threshold for one kind moves to `operatorFrom`. */
export interface FeedbackChange {
  kind: Exclude<RequestKind, 'unknown'>;
  /** `lower`: assistant calls marked worth it; `raise`: operator calls marked not worth it. */
  direction: 'lower' | 'raise';
  operatorFrom: number;
  /** How many marks make the pattern. */
  marks: number;
  /** The rule id the change writes. */
  ruleId: string;
}

export interface FeedbackProposal {
  changes: FeedbackChange[];
  /** The whole policy proposed, the active one with the changes applied. */
  policy: ValuePolicy;
}

/** What the policy would do now with a marked item, ignoring calendar limits (they move nothing down). */
function outcomeNow(policy: ValuePolicy, mark: FeedbackMark): PolicyOutcome | 'decline_hold' {
  return decide(
    policy,
    { score: mark.score, thin: false, hold: null, kind: mark.kind },
    { item: mark.item.kind, source: mark.source, eventType: mark.eventType, at: null, load: { day: 0, week: 0 } },
  ).outcome;
}

const onlyKind = (rule: PolicyRule, kind: RequestKind) => {
  const keys = Object.keys(rule.when);
  return keys.length === 1 && rule.when.kind === kind;
};

/** The policy with the operator threshold for `kind` set to `from`: the kind's own rule if it has one, else a new one at the end. */
function withThreshold(
  policy: ValuePolicy,
  kind: RequestKind,
  from: number,
): { policy: ValuePolicy; ruleId: string } | null {
  const rules = [...policy.rules];
  const index = rules.findIndex((r) => onlyKind(r, kind));
  if (index >= 0) {
    const old = rules[index] as PolicyRule;
    rules[index] = { id: old.id, when: { kind } as PolicyRule['when'], operator_from: from };
    return { policy: { ...policy, rules }, ruleId: old.id };
  }
  if (rules.length >= POLICY_RULES_MAX) return null;
  const taken = new Set(rules.map((r) => r.id));
  let id = `feedback_${kind}`;
  for (let n = 2; taken.has(id); n += 1) id = `feedback_${kind}_${n}`;
  rules.push({ id, when: { kind } as PolicyRule['when'], operator_from: from });
  return { policy: { ...policy, rules }, ruleId: id };
}

/**
 * The change the marks ask for, or null when no pattern holds. Per kind: at least `FEEDBACK_MIN` assistant
 * calls marked worth it that the active policy would still send to the assistant lower the operator's
 * threshold for that kind to the lowest of their numbers; at least as many operator calls marked not worth
 * it raise it to one above the highest. A kind with both is a mixed signal and proposes nothing. Every
 * change is checked by replaying its own marks: each must land where the operator said it should.
 */
export function proposeFromMarks(policy: ValuePolicy, marks: readonly FeedbackMark[]): FeedbackProposal | null {
  let proposed: ValuePolicy = structuredClone(policy);
  const changes: FeedbackChange[] = [];
  for (const kind of REQUEST_KINDS) {
    const ofKind = marks.filter((m) => m.kind === kind);
    const missed = ofKind.filter(
      (m) => m.worthIt && m.outcome === 'assistant' && outcomeNow(policy, m) === 'assistant',
    );
    const wasted = ofKind.filter((m) => !m.worthIt && m.outcome === 'operator' && outcomeNow(policy, m) === 'operator');
    const lower = missed.length >= FEEDBACK_MIN;
    const raise = wasted.length >= FEEDBACK_MIN;
    if (lower === raise) continue;
    const group = lower ? missed : wasted;
    const from = lower ? Math.min(...group.map((m) => m.score)) : Math.max(...group.map((m) => m.score)) + 1;
    if (from > 100) continue;
    const next = withThreshold(proposed, kind, from);
    if (next === null) continue;
    const lands = group.every((m) => (outcomeNow(next.policy, m) === 'operator') === lower);
    if (!lands) continue;
    proposed = next.policy;
    changes.push({
      kind,
      direction: lower ? 'lower' : 'raise',
      operatorFrom: from,
      marks: group.length,
      ruleId: next.ruleId,
    });
  }
  if (changes.length === 0) return null;
  return { changes, policy: valuePolicySchema.parse(proposed) };
}

/**
 * How many past items would have moved under `proposed`: the current rating of every rated item of each
 * receptionist that has an outcome, decided under the active policy and under the proposal, on copies;
 * nothing is stored and no outcome changes.
 */
export async function replayCount(home: HomePath, active: ValuePolicy, proposed: ValuePolicy): Promise<number> {
  const slugs = await withRegistry(home, async (store) =>
    (await store.all<{ slug: string }>('select distinct slug from value_outcomes order by slug')).map((r) => r.slug),
  );
  let moved = 0;
  for (const slug of slugs) {
    let file: Awaited<ReturnType<typeof openReceptionistFile>>;
    try {
      file = await openReceptionistFile(home, slug as Slug);
    } catch {
      // A receptionist that was removed has nothing left to replay.
      continue;
    }
    try {
      for (const rating of await listRatings(file.store, { limit: REPLAY_LIMIT })) {
        const facts = await factsOf(file.store, rating.item);
        if (facts === null) continue;
        const item = { ...facts, item: rating.item.kind, load: { day: 0, week: 0 } };
        if (decide(active, rating, item).outcome !== decide(proposed, rating, item).outcome) moved += 1;
      }
    } finally {
      await file.close();
    }
  }
  return moved;
}

/** One line per change, for the approval's summary: fixed words, kinds and numbers only. */
export function changeLine(change: FeedbackChange): string {
  const kind = change.kind.replaceAll('_', ' ');
  return change.direction === 'lower'
    ? `${change.marks} assistant calls of kind ${kind} marked worth it: ${kind} items go to you from ${change.operatorFrom} (rule ${change.ruleId})`
    : `${change.marks} calls of kind ${kind} you took marked not worth it: ${kind} items go to you from ${change.operatorFrom} (rule ${change.ruleId})`;
}
