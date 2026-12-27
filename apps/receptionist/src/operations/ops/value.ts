// The value rating operations (s21-value-rating, PANT-3402, D27): read the rating of a booking or a
// mail thread, with its reasons and their sources, and list the current ratings. Operator only
// (`read_sensitive`): a guest token never reads them. Fact names, notes, bands and red flags are fixed
// words from code; a guest's claims, the place a fact was found and a mail thread's id can come from
// outside, so the output marks them untrusted and the API and MCP return them in the `untrusted` envelope.
// A CRM's notes and refs (s21-crm-gigradar) are marked the same way; its rating is operator-only like the rest.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { openBookingStore } from '../../booking/store.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Slug } from '../../store/slug.js';
import type { Store } from '../../store/sqlite.js';
import {
  ALL_KINDS,
  AUTONOMY_KINDS,
  AUTONOMY_LEVELS,
  AUTONOMY_WHAT,
  AutonomyError,
  type AutonomyKind,
  type AutonomyLevel,
  autonomyView,
  isRaise,
  RAISE_AFTER,
  setAutonomy,
} from '../../value/autonomy.js';
import { changeLine, listMarks, markWorthIt, proposeFromMarks, readMark, replayCount } from '../../value/feedback.js';
import { factsOf } from '../../value/outcomes.js';
import {
  CONFIRM_MODES,
  DECISION_NOTE_TEXT,
  type DecisionNote,
  POLICY_OUTCOMES,
  VALUE_OUTCOMES,
  valuePolicySchema,
  weightsOf,
} from '../../value/policy.js';
import {
  applyValuePolicy,
  checkValueProposal,
  PAIR_NOTE_TEXT,
  type PairNote,
  readValueOutcome,
  readValuePolicy,
  type StoredOutcome,
  ValuePolicyError,
} from '../../value/policy-store.js';
import { currentRating, listRatings, ratingHistory, type StoredRating } from '../../value/store.js';
import {
  type Answer,
  answerSuggestion,
  applyToMeetings,
  listSuggestions,
  readSuggestion,
  SUGGESTION_STATES,
  type Suggestion,
  SuggestionError,
  suggestionCounts,
} from '../../value/suggest.js';
import {
  CRM_REFUSALS,
  FACT_NOTES,
  RED_FLAG_NOTES,
  REQUEST_KINDS,
  VALUE_BANDS,
  VALUE_FACTS,
  VALUE_HOLDS,
  VALUE_ITEM_KINDS,
  VALUE_RED_FLAGS,
  VALUE_SOURCES,
} from '../../value/types.js';
import { ForbiddenOperationError, OperationError, RejectedApprovalError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';
import { callerText, limitField, recordIdField } from './records.js';
import { connectionField } from './threads.js';

const KINDS = [...REQUEST_KINDS, 'unknown'] as const;

const CRM_OUTCOMES = ['operator', 'together', 'assistant', 'decline_hold'] as const;
const REFUSALS = Object.keys(CRM_REFUSALS) as [keyof typeof CRM_REFUSALS, ...(keyof typeof CRM_REFUSALS)[]];

/** A CRM's suggestion (s21-crm-gigradar): checked values and fixed lines, with the CRM's own words as data. */
const crmOutput = () =>
  z
    .strictObject({
      rating: z.number().int().min(0).max(100),
      outcome: z.enum(CRM_OUTCOMES).nullable(),
      outcome_counts: z.boolean(),
      role: z.string().nullable(),
      assistant: z.string().nullable(),
      refused: z.array(z.strictObject({ refusal: z.enum(REFUSALS), note: z.string() })),
      notes: z.array(untrusted(z.string(), { source: 'party' })),
      refs: z.array(untrusted(z.string(), { source: 'party' })),
    })
    .nullable();

const ratingOutput = () =>
  z.strictObject({
    item: z.enum(VALUE_ITEM_KINDS),
    connection: z.string(),
    id: untrusted(z.string(), { source: 'party' }),
    version: z.number().int(),
    score: z.number().int().min(0).max(100),
    band: z.enum(VALUE_BANDS),
    thin: z.boolean(),
    hold: z.enum(VALUE_HOLDS).nullable(),
    kind: z.enum(KINDS),
    sources: z.array(z.enum(VALUE_SOURCES)),
    reasons: z.array(
      z.strictObject({
        fact: z.enum(VALUE_FACTS),
        source: z.enum(VALUE_SOURCES),
        points: z.number().int(),
        note: z.string(),
        kind: z.enum(KINDS).nullable(),
        level: z.string().nullable(),
        found_in: callerText(),
        crm: crmOutput(),
      }),
    ),
    claims: z.array(z.strictObject({ source: z.enum(VALUE_SOURCES), points: z.literal(0), text: callerText() })),
    red_flags: z.array(z.strictObject({ flag: z.enum(VALUE_RED_FLAGS), note: z.string() })),
    rated_at: z.string(),
  });

type RatingOut = z.infer<ReturnType<typeof ratingOutput>>;

function present(r: StoredRating): RatingOut {
  return {
    item: r.item.kind,
    connection: r.item.channel,
    id: r.item.id,
    version: r.version,
    score: r.score,
    band: r.band,
    thin: r.thin,
    hold: r.hold,
    kind: r.kind,
    sources: r.sources,
    reasons: r.reasons.map((x) => ({
      fact: x.fact,
      source: x.source,
      points: x.points,
      note: x.note,
      kind: x.kind ?? null,
      level: x.level ?? null,
      found_in: x.ref,
      crm:
        x.crm === undefined
          ? null
          : {
              rating: x.crm.rating,
              outcome: x.crm.outcome,
              outcome_counts: x.crm.outcomeCounts,
              role: x.crm.role,
              assistant: x.crm.assistant,
              refused: x.crm.refused.map((refusal) => ({ refusal, note: CRM_REFUSALS[refusal] })),
              notes: x.crm.notes,
              refs: x.crm.refs,
            },
    })),
    claims: r.claims.map((c) => ({ source: c.source, points: 0, text: c.text })),
    red_flags: r.redFlags.map((flag) => ({ flag, note: RED_FLAG_NOTES[flag] })),
    rated_at: r.ratedAt,
  };
}

async function withStore<T>(home: HomePath, slug: Slug, fn: (store: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug);
  try {
    return await fn(file.store);
  } finally {
    await file.close();
  }
}

const getInput = z.strictObject({
  slug: slugField,
  item: z.enum(VALUE_ITEM_KINDS),
  id: recordIdField,
  connection: connectionField.optional(),
  history: z.boolean().default(false),
});
const outcomeOutput = z.strictObject({
  outcome: z.enum(VALUE_OUTCOMES),
  /** The band (`band:<from>`), the rule (`rule:<id>`) or the scam hold (`hold`) that decided. */
  decided_by: z.string(),
  over_limit: z.boolean(),
  waits: z.boolean(),
  /** The role and assistant that take it (`assign` in the policy); null for the operator and a hold. */
  assigned: z.strictObject({ role: z.string(), assistant: z.string() }).nullable(),
  notes: z.array(z.strictObject({ code: z.string(), note: z.string() })),
  policy_revision: z.number().int().min(0),
  rating_version: z.number().int(),
  decided_at: z.string(),
});

const noteText = (code: DecisionNote | PairNote): string =>
  code in DECISION_NOTE_TEXT ? DECISION_NOTE_TEXT[code as DecisionNote] : PAIR_NOTE_TEXT[code as PairNote];

function presentOutcome(o: StoredOutcome): z.infer<typeof outcomeOutput> {
  return {
    outcome: o.outcome,
    decided_by: o.by,
    over_limit: o.overLimit,
    waits: o.waits,
    assigned: o.pair,
    notes: o.notes.map((code) => ({ code, note: noteText(code) })),
    policy_revision: o.policyRevision,
    rating_version: o.ratingVersion,
    decided_at: o.decidedAt,
  };
}

const getOutput = z.strictObject({
  rating: ratingOutput(),
  history: z.array(ratingOutput()),
  /** What the operator's value policy decides for it (s21-value-policy): computed and shown, not applied yet. */
  outcome: outcomeOutput.nullable(),
  /** The operator's worth-it mark on it (s21-value-feedback), if any. */
  feedback: z.strictObject({ worth_it: z.boolean(), marked_at: z.string() }).nullable(),
});

export const valueRatingGetOperation: Operation<typeof getInput, typeof getOutput> = {
  name: 'value.rating.get',
  description:
    'Show the value rating of one booking or mail thread (the connection defaults to channel.gmail for a thread): the number, its band, every reason with its source, claims (0 points) and red flags. With history, every earlier rating too, newest first.',
  input: getInput,
  output: getOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, item, id, connection, history }) {
    const ref = { kind: item, channel: item === 'thread' ? (connection ?? 'channel.gmail') : '', id };
    const found = await withStore(ctx.home, slug, async (store) =>
      history ? ratingHistory(store, ref) : [await currentRating(store, ref)].filter((r) => r !== null),
    );
    const [current, ...earlier] = found;
    if (!current)
      throw new OperationError(
        `There is no value rating of ${item} ${id} for receptionist ${slug} yet; run cardea value list ${slug}.`,
      );
    const outcome = await readValueOutcome(ctx.home, slug, ref);
    const mark = await readMark(ctx.home, slug, ref);
    return {
      rating: present(current),
      history: earlier.map(present),
      outcome: outcome && presentOutcome(outcome),
      feedback: mark && { worth_it: mark.worthIt, marked_at: mark.markedAt },
    };
  },
};

const listInput = z.strictObject({
  slug: slugField,
  item: z.enum(VALUE_ITEM_KINDS).optional(),
  band: z.enum(VALUE_BANDS).optional(),
  limit: limitField,
});
const listOutput = z.strictObject({ ratings: z.array(ratingOutput()) });

export const valueRatingsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'value.ratings.list',
  description: 'List the current value rating of each booking and mail thread, newest rated first.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, item, band, limit }) {
    const ratings = await withStore(ctx.home, slug, (store) => listRatings(store, { kind: item, band, limit }));
    return { ratings: ratings.map(present) };
  },
};

// ---------------------------------------------------------------------------------------------------------
// The operator's value policy (s21-value-policy, PANT-3403, D117), install-wide:
//
//   value.policy.get      the active revision (the shipped policy is revision 0) and the open proposals
//   value.policy.propose  checks a whole new policy against a base revision and stores a pending approval
//   value.policy.apply    the approval itself: a person approves it at the terminal or, signed in, in the
//                         browser (D110); it rechecks the base revision and the pairs, so a stale one is
//                         rejected and audited (`approval_rejected`, reason `stale`)
//
// All three need install authority: a token limited to some receptionists is refused (D10, D58).

export const VALUE_POLICY_APPLY = 'value.policy.apply';

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const pendingField = z.strictObject({ id: z.string(), summary: z.string(), expires_at: z.string() });

const policyGetInput = z.strictObject({});
const policyGetOutput = z.strictObject({
  /** 0 while the shipped policy is in force. */
  revision: z.number().int().min(0),
  policy: valuePolicySchema,
  approved_at: z.string().nullable(),
  /** Proposals waiting for a person; none of them changes any outcome yet. */
  pending: z.array(pendingField),
  /**
   * The points in force for every fact a policy may weigh and every request kind, with the shipped ones and the
   * fixed note of each fact, so a screen shows them without its own copy (PANT-3506).
   */
  points: z.strictObject({
    facts: z.array(z.strictObject({ fact: z.string(), note: z.string(), points: z.number(), shipped: z.number() })),
    kinds: z.array(z.strictObject({ kind: z.enum(REQUEST_KINDS), points: z.number(), shipped: z.number() })),
  }),
});

export const valuePolicyGetOperation: Operation<typeof policyGetInput, typeof policyGetOutput> = {
  name: 'value.policy.get',
  description:
    "Show this install's value policy: the bands (from which number the operator, together and the assistant take a booking), the per-kind rules, the pair per outcome, the calendar limits and the points per fact, with the revision and any proposals still waiting for approval. The shipped policy is revision 0: 70 and up goes to the operator, everything else to the assistant, with no together band.",
  input: policyGetInput,
  output: policyGetOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'value.policy.get');
    const active = await readValuePolicy(ctx.home);
    const pending = await withApprovalsStore(ctx.home, (store) => store.listPending());
    return {
      revision: active.revision,
      policy: active.policy,
      approved_at: active.approvedAt,
      pending: pending
        .filter((p) => p.operation === VALUE_POLICY_APPLY)
        .map((p) => ({ id: p.id, summary: p.summary, expires_at: new Date(p.expiresAt).toISOString() })),
      points: pointsOf(active.policy),
    };
  },
};

function pointsOf(policy: z.infer<typeof valuePolicySchema>) {
  const shipped = weightsOf({ weights: {}, kind_weights: {} });
  const now = weightsOf(policy);
  return {
    facts: VALUE_FACTS.filter((fact) => fact !== 'crm_no_answer').map((fact) => ({
      fact,
      note: FACT_NOTES[fact],
      points: now.facts[fact],
      shipped: shipped.facts[fact],
    })),
    kinds: REQUEST_KINDS.map((kind) => ({ kind, points: now.kinds[kind], shipped: shipped.kinds[kind] })),
  };
}

const policyChangeInput = z.strictObject({
  /** The revision this proposal was made against; it applies only while that one is still active. */
  base_revision: z.number().int().min(0),
  /** The whole new policy, in the shape `value.policy.get` prints it. */
  policy: valuePolicySchema,
});
const policyChangeOutput = z.strictObject({
  /** `pending` when proposed; `applied` when a person approved it. */
  status: z.enum(['pending', 'applied']),
  /** The active revision after this call: unchanged while pending. */
  revision: z.number().int().min(0),
  pending_approval: pendingField.nullable(),
});

const OUTCOME_WORDS = { operator: 'you', together: 'you and the assistant', assistant: 'the assistant' } as const;

function policySummary(input: z.infer<typeof policyChangeInput>): string {
  const p = input.policy;
  const bands = [...p.bands]
    .sort((a, b) => b.from - a.from)
    .map((b) => `${OUTCOME_WORDS[b.outcome]} from ${b.from} points`)
    .join(', ');
  const n = p.rules.length;
  const limits = [
    p.limits.per_day === null ? null : `at most ${p.limits.per_day} calls of yours a day`,
    p.limits.per_week === null ? null : `at most ${p.limits.per_week} a week`,
    p.limits.blocks.length === 0 ? null : `${p.limits.blocks.length} time(s) kept free`,
  ].filter((x) => x !== null);
  const waits = p.confirm === 'every' ? 'each one waits for your yes' : 'calls you take wait for your yes';
  return `Change who takes which request: ${bands}; ${n} rule${n === 1 ? '' : 's'}; ${limits.length === 0 ? 'no limit on your calls' : limits.join(', ')}; ${waits} (in place of rule list ${input.base_revision}).`;
}

async function proposePolicy(ctx: OperationContext, input: z.infer<typeof policyChangeInput>, why?: string) {
  // Checked now so a stale base or a pair that crosses the wall is said at once, then held for a person.
  try {
    await checkValueProposal(ctx.home, input.base_revision, input.policy);
  } catch (error) {
    if (error instanceof ValuePolicyError) throw new OperationError(error.message);
    throw error;
  }
  const pending = await withApprovalsStore(ctx.home, (store) =>
    store.request({
      operation: VALUE_POLICY_APPLY,
      input,
      summary: why === undefined ? policySummary(input) : `${why} ${policySummary(input)}`,
      surface: ctx.via,
    }),
  );
  return {
    status: 'pending' as const,
    revision: input.base_revision,
    pending_approval: {
      id: pending.id,
      summary: pending.summary,
      expires_at: new Date(pending.expiresAt).toISOString(),
    },
  };
}

export const valuePolicyProposeOperation: Operation<typeof policyChangeInput, typeof policyChangeOutput> = {
  name: 'value.policy.propose',
  description:
    'Propose a whole new value policy for this install against a base revision. It is checked at once (the base must be the active revision; each pair must be an outside role and an assistant that role allows) and stored as a pending value.policy.apply approval. Outcomes keep the old revision until a person approves it at the terminal or, signed in, in the browser.',
  input: policyChangeInput,
  output: policyChangeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  async handler(ctx, input) {
    requireInstallAuthority(ctx, 'value.policy.propose');
    return proposePolicy(ctx, input);
  },
};

export const valuePolicyApplyOperation: Operation<typeof policyChangeInput, typeof policyChangeOutput> = {
  name: VALUE_POLICY_APPLY,
  description:
    'Apply a new value policy for this install against a base revision. Every surface only stores a pending approval; it applies when a person approves it at the terminal or, signed in, in the browser. At that moment the base revision and the pairs are checked again: a stale base is rejected and audited, and nothing changes.',
  input: policyChangeInput,
  output: policyChangeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: { required: () => false, describe: policySummary, scriptable: false },
  // A stale base or a pair that crosses the wall is said before anything is stored, so a person is never asked
  // to approve what would then be rejected (PANT-3506). The stale text names revisions only; a pair problem is
  // said without the names that were given.
  async precheck(check, input) {
    try {
      await checkValueProposal(check.home, input.base_revision, input.policy);
      return undefined;
    } catch (error) {
      if (!(error instanceof ValuePolicyError)) throw error;
      return error.code === 'stale'
        ? error.message
        : 'A pair in this policy names a role or assistant this install does not allow for it; nothing changed. Pick the pair again from the roles shown.';
    }
  },
  async handler(ctx, input) {
    requireInstallAuthority(ctx, VALUE_POLICY_APPLY);
    if (ctx.approvalId === undefined) return proposePolicy(ctx, input);
    try {
      const applied = await applyValuePolicy(ctx.home, {
        baseRevision: input.base_revision,
        policy: input.policy,
        approvalId: ctx.approvalId,
      });
      return { status: 'applied', revision: applied.revision, pending_approval: null };
    } catch (error) {
      if (error instanceof ValuePolicyError) {
        throw new RejectedApprovalError(error.code === 'stale' ? 'stale' : 'invalid', error.message);
      }
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------------------------------------
// Feedback from outcomes (s21-value-feedback, PANT-3407, D106, D117): the operator marks a decided item
// worth it or not. A pattern over enough marks of one kind proposes a per-kind rule as a pending
// value.policy.apply approval, with how many past items would move, replayed on a copy. A value policy
// change is always `ask`: the improvement loop's auto settings are never read here, and nothing changes
// until a person approves it at the terminal or, signed in, in the browser.

export const VALUE_FEEDBACK_MARK = 'value.feedback.mark';

const yesNo = z.union([z.boolean(), z.enum(['yes', 'no']).transform((v) => v === 'yes')]);

const markInput = z.strictObject({
  slug: slugField,
  item: z.enum(VALUE_ITEM_KINDS),
  id: recordIdField,
  connection: connectionField.optional(),
  /** Was the call worth it? `yes` or `no`. */
  worth_it: yesNo,
});
const markOutput = z.strictObject({
  item: z.enum(VALUE_ITEM_KINDS),
  id: untrusted(z.string(), { source: 'party' }),
  worth_it: z.boolean(),
  /** The outcome, number and kind the item had when it was marked. */
  outcome: z.enum(VALUE_OUTCOMES),
  score: z.number().int().min(0).max(100),
  kind: z.enum(KINDS),
  marked_at: z.string(),
  /** The change the marks propose, waiting for a person; null when no pattern holds yet. */
  proposal: z
    .strictObject({
      changes: z.array(
        z.strictObject({
          kind: z.enum(REQUEST_KINDS),
          direction: z.enum(['lower', 'raise']),
          operator_from: z.number().int().min(0).max(100),
          marks: z.number().int().min(1),
          rule: z.string(),
        }),
      ),
      /** How many past items would get another outcome under the proposal, replayed on a copy. */
      replay_moved: z.number().int().min(0),
      pending_approval: pendingField,
    })
    .nullable(),
  /** Why no proposal was made, when one could have been (a token limited to some receptionists). */
  note: z.string().nullable(),
});

export const valueFeedbackMarkOperation: Operation<typeof markInput, typeof markOutput> = {
  name: VALUE_FEEDBACK_MARK,
  description:
    'Mark a decided booking or mail thread as worth it (yes) or not (no) after its call, replacing an earlier mark. When three or more marks of one kind point the same way (assistant calls worth it, or operator calls not worth it), it proposes a per-kind rule that moves the operator threshold for that kind, with how many past items would move, replayed on a copy. The proposal is a pending value.policy.apply approval: the policy stays unchanged until a person approves it, whatever the improve settings say.',
  input: markInput,
  output: markOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, item, id, connection, worth_it }) {
    const ref = { kind: item, channel: item === 'thread' ? (connection ?? 'channel.gmail') : '', id };
    const outcome = await readValueOutcome(ctx.home, slug, ref);
    if (outcome === null)
      throw new OperationError(
        `There is no decided outcome for ${item} ${id} of receptionist ${slug} yet, so there is nothing to mark; run cardea value show ${slug} ${item} ${id}.`,
      );
    const found = await withStore(ctx.home, slug, async (store) => ({
      rating: await currentRating(store, ref),
      facts: await factsOf(store, ref),
    }));
    if (found.rating === null || found.facts === null)
      throw new OperationError(`The ${item} ${id} of receptionist ${slug} is gone, so there is nothing to mark.`);
    const mark = await markWorthIt(ctx.home, {
      outcome,
      worthIt: worth_it,
      kind: found.rating.kind,
      source: found.facts.source,
      eventType: found.facts.eventType,
    });
    const base = {
      item,
      id,
      worth_it: mark.worthIt,
      outcome: mark.outcome,
      score: mark.score,
      kind: mark.kind,
      marked_at: mark.markedAt,
    };
    // The proposal is install-wide, so only a caller with install authority makes one (D10, D58).
    if (ctx.receptionists !== undefined)
      return {
        ...base,
        proposal: null,
        note: 'Marked. A token limited to some receptionists makes no policy proposal.',
      };
    const active = await readValuePolicy(ctx.home);
    const proposed = proposeFromMarks(active.policy, await listMarks(ctx.home));
    if (proposed === null) return { ...base, proposal: null, note: null };
    const moved = await replayCount(ctx.home, active.policy, proposed.policy);
    const input = { base_revision: active.revision, policy: proposed.policy };
    // The same proposal still waiting is not asked twice.
    const waiting = (await withApprovalsStore(ctx.home, (store) => store.listPending())).find(
      (p) => p.operation === VALUE_POLICY_APPLY && isDeepStrictEqual(JSON.parse(p.inputJson), input),
    );
    const why = `From your worth-it marks: ${proposed.changes.map(changeLine).join('; ')}. Replayed on a copy: ${moved} past item${moved === 1 ? '' : 's'} would move.`;
    const pending_approval = waiting
      ? { id: waiting.id, summary: waiting.summary, expires_at: new Date(waiting.expiresAt).toISOString() }
      : (await proposePolicy(ctx, input, why)).pending_approval;
    return {
      ...base,
      proposal: {
        changes: proposed.changes.map((c) => ({
          kind: c.kind,
          direction: c.direction,
          operator_from: c.operatorFrom,
          marks: c.marks,
          rule: c.ruleId,
        })),
        replay_moved: moved,
        pending_approval,
      },
      note: null,
    };
  },
};

// The operator's answer to each outcome (s21-suggest-confirm, PANT-3404, D117), per receptionist:
//
//   value.suggestions.list     the suggestions waiting for the operator (or all), with the rating and its
//                              reasons, the proposed outcome and pair, and the counts per kind
//   value.suggestion.confirm   assigns what was proposed
//   value.suggestion.change    assigns another outcome, or another allowed pair on an outside role
//   value.suggestion.drop      assigns nothing: the item keeps the path it had
//
// Confirmed operations, not approval-required: a signed-in person answers in the browser, the CLI asks before
// it runs, and an API or MCP client confirms by calling it with the operation's confirmation text. The
// rating, its reasons and the assignment are operator only (`read_sensitive`); the item's id and the
// rating's outside text are marked untrusted.

const pairOutput = z.strictObject({ role: z.string(), assistant: z.string() }).nullable();

const suggestionOutput = z.strictObject({
  id: z.string(),
  item: z.enum(VALUE_ITEM_KINDS),
  connection: z.string(),
  item_id: untrusted(z.string(), { source: 'party' }),
  kind: z.enum(KINDS),
  score: z.number().int().min(0).max(100),
  rating_version: z.number().int(),
  policy_revision: z.number().int().min(0),
  proposed: z.enum(VALUE_OUTCOMES),
  proposed_to: pairOutput,
  waits: z.boolean(),
  state: z.enum(SUGGESTION_STATES),
  /** Assigned at once with a notice under `assign_and_tell`; it can be changed or dropped until the call starts. */
  told: z.boolean(),
  assigned: z.enum(VALUE_OUTCOMES).nullable(),
  assigned_to: pairOutput,
  /** The current rating with its reasons; null when the item has none any more. */
  rating: ratingOutput().nullable(),
  created_at: z.string(),
  answered_at: z.string().nullable(),
});

function presentSuggestion(s: Suggestion, rating: StoredRating | null): z.infer<typeof suggestionOutput> {
  return {
    id: s.id,
    item: s.item.kind,
    connection: s.item.channel,
    item_id: s.item.id,
    kind: s.kind,
    score: s.score,
    rating_version: s.ratingVersion,
    policy_revision: s.policyRevision,
    proposed: s.proposed,
    proposed_to: s.proposedPair,
    waits: s.waits,
    state: s.state,
    told: s.told,
    assigned: s.assigned,
    assigned_to: s.assignedPair,
    rating: rating === null ? null : present(rating),
    created_at: s.createdAt,
    answered_at: s.answeredAt,
  };
}

const suggestionsListInput = z.strictObject({
  slug: slugField,
  state: z.enum([...SUGGESTION_STATES, 'all']).default('pending'),
  limit: limitField,
});
const suggestionsListOutput = z.strictObject({
  /** `operator_calls` (the default) or `every`: which assignments wait for the operator. */
  confirm: z.enum(CONFIRM_MODES),
  suggestions: z.array(suggestionOutput),
  /** Confirmations, changes and drops per request kind (for the autonomy ladder). */
  counts: z.array(
    z.strictObject({
      kind: z.string(),
      confirmed: z.number().int(),
      changed: z.number().int(),
      dropped: z.number().int(),
    }),
  ),
});

export const valueSuggestionsListOperation: Operation<typeof suggestionsListInput, typeof suggestionsListOutput> = {
  name: 'value.suggestions.list',
  description:
    "List one receptionist's value suggestions, newest first: the pending ones by default (an operator call, a together call when that band is on, anything that waits, or every assignment under the `every` setting), or those of one state, or all. Each has the rating with its reasons, the proposed outcome, role and assistant, and what was assigned. Also the counts of confirmations, changes and drops per request kind.",
  input: suggestionsListInput,
  output: suggestionsListOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, state, limit }) {
    const suggestions = await listSuggestions(ctx.home, slug, { state, limit });
    const ratings = await withStore(ctx.home, slug, async (store) =>
      Promise.all(suggestions.map((s) => currentRating(store, s.item))),
    );
    const { policy } = await readValuePolicy(ctx.home);
    return {
      confirm: policy.confirm,
      suggestions: suggestions.map((s, i) => presentSuggestion(s, ratings[i] ?? null)),
      counts: await suggestionCounts(ctx.home, slug),
    };
  },
};

const answerOutput = z.strictObject({
  suggestion: suggestionOutput,
  /** What is in force for the item now; null: it runs on the path it had without a value policy. */
  in_force: z.strictObject({ outcome: z.enum(VALUE_OUTCOMES), assigned_to: pairOutput, state: z.string() }).nullable(),
  /** The meetings whose assistant was set from it. */
  meetings: z.array(z.string()),
});

async function answer(
  ctx: OperationContext,
  slug: Slug,
  id: string,
  given: Answer,
): Promise<z.infer<typeof answerOutput>> {
  let result: Awaited<ReturnType<typeof answerSuggestion>>;
  try {
    // One assigned with a notice (s21-autonomy-ladder) can be answered until its booked call starts.
    const before = await readSuggestion(ctx.home, slug, id);
    const started =
      before?.told === true && before.state === 'auto' && before.item.kind === 'booking'
        ? await withStore(ctx.home, slug, async (store) => {
            const booking = await (await openBookingStore(store)).get(before.item.id);
            return booking !== undefined && Date.parse(booking.slotStart) <= Date.now();
          })
        : false;
    result = await answerSuggestion(ctx.home, slug, id, given, undefined, { started });
  } catch (error) {
    if (error instanceof SuggestionError) throw new OperationError(error.message);
    throw error;
  }
  const { suggestion, assignment } = result;
  const { rating, meetings } = await withStore(ctx.home, slug, async (store) => ({
    rating: await currentRating(store, suggestion.item),
    meetings:
      assignment !== null && suggestion.item.kind === 'booking'
        ? await applyToMeetings(store, slug, suggestion.item.id, assignment)
        : [],
  }));
  return {
    suggestion: presentSuggestion(suggestion, rating),
    in_force: assignment && { outcome: assignment.outcome, assigned_to: assignment.pair, state: assignment.state },
    meetings,
  };
}

const suggestionIdField = z.string().regex(/^vs_[0-9a-f]{24}$/, 'a suggestion id, vs_ and 24 hex digits');
const answerInput = z.strictObject({ slug: slugField, id: suggestionIdField });

export const valueSuggestionConfirmOperation: Operation<typeof answerInput, typeof answerOutput> = {
  name: 'value.suggestion.confirm',
  description:
    'Confirm one pending value suggestion: its proposed outcome, role and assistant are assigned, and a booked meeting of this receptionist gets that assistant. A suggestion already answered or superseded is refused.',
  input: answerInput,
  output: answerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id }) => `Assign what value suggestion ${id} of ${slug} proposes.`,
    scriptable: true,
  },
  handler: (ctx, { slug, id }) => answer(ctx, slug, id, { kind: 'confirm' }),
};

const changeInput = z.strictObject({
  slug: slugField,
  id: suggestionIdField,
  outcome: z.enum(POLICY_OUTCOMES),
  /** For together or assistant: an outside role; the proposed one, or this receptionist, when absent. */
  role: slugField.optional(),
  /** An assistant the role allows; the role's default when absent. */
  assistant: slugField.optional(),
});

export const valueSuggestionChangeOperation: Operation<typeof changeInput, typeof answerOutput> = {
  name: 'value.suggestion.change',
  description:
    "Change one pending value suggestion, or one assigned at once with a notice under assign_and_tell until its call starts, and assign that instead: another outcome (operator, together, assistant) and, for together or assistant, an outside role and an assistant it allows (the role's default when none is named). An inside role or an assistant the role does not allow is refused.",
  input: changeInput,
  output: answerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id, outcome, role, assistant }) =>
      `Assign ${outcome}${role === undefined ? '' : ` on ${role}`}${assistant === undefined ? '' : ` with ${assistant}`} instead of what value suggestion ${id} of ${slug} proposes.`,
    scriptable: true,
  },
  handler: (ctx, { slug, id, outcome, role, assistant }) =>
    answer(ctx, slug, id, {
      kind: 'change',
      outcome,
      ...(role === undefined ? {} : { role }),
      ...(assistant === undefined ? {} : { assistant }),
    }),
};

export const valueSuggestionDropOperation: Operation<typeof answerInput, typeof answerOutput> = {
  name: 'value.suggestion.drop',
  description:
    'Drop one pending value suggestion, or one assigned at once with a notice under assign_and_tell until its call starts: nothing is assigned from it, and the item keeps what was in force before (or its path without a value policy).',
  input: answerInput,
  output: answerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id }) => `Drop value suggestion ${id} of ${slug}; nothing is assigned from it.`,
    scriptable: true,
  },
  handler: (ctx, { slug, id }) => answer(ctx, slug, id, { kind: 'drop' }),
};

// The autonomy ladder (s21-autonomy-ladder, PANT-3405, D117), per receptionist and request kind:
//
//   value.autonomy.show   the level of each kind, the base level and the raises a clean record supports
//   value.autonomy.set    sets the level of one kind, or `*` for every kind without its own
//
// Lowering a level works on every surface. Raising one is a protected setting (D41, D93, D110): over the API
// and MCP it is only a pending approval that a person approves at the terminal, typing the code back, or signed
// in in the browser; at the CLI the person confirms it in an interactive terminal. Cardea suggests a raise
// after a clean record of one kind and never raises itself.

const autonomyLevelOutput = z.enum(AUTONOMY_LEVELS);

const autonomyShowInput = z.strictObject({ slug: slugField });
const autonomyShowOutput = z.strictObject({
  /** The level of every kind without its own: `*` when set, else what the policy's `confirm` stands for. */
  base: autonomyLevelOutput,
  /** The level in force for each request kind. */
  kinds: z.array(z.strictObject({ kind: z.enum(AUTONOMY_KINDS), level: autonomyLevelOutput, set_here: z.boolean() })),
  /** What each level does, fixed text. */
  levels: z.array(z.strictObject({ level: autonomyLevelOutput, what: z.string() })),
  /** Raises the record supports; each waits for a person. Nothing is raised by Cardea itself. */
  raises: z.array(
    z.strictObject({
      kind: z.enum(AUTONOMY_KINDS),
      from: autonomyLevelOutput,
      to: autonomyLevelOutput,
      confirmed: z.number().int().min(0),
      next: z.string(),
    }),
  ),
  /** Confirmations of one kind, with no change or drop since its level was set, before a raise is suggested. */
  raise_after: z.number().int(),
});

export const valueAutonomyShowOperation: Operation<typeof autonomyShowInput, typeof autonomyShowOutput> = {
  name: 'value.autonomy.show',
  description:
    "Show one receptionist's autonomy ladder for value assignments, per request kind: suggest (every assignment waits for you), assistant_calls (the default: an assistant call assigns itself, an operator call waits) or assign_and_tell (an operator call is assigned at once too, with a notice, changeable until the call starts). Also the raises a clean record supports: after ten confirmations of one kind with no change or drop, Cardea suggests the next level and changes nothing. A thin rating, a limit and a scam hold wait at every level.",
  input: autonomyShowInput,
  output: autonomyShowOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug }) {
    const view = await autonomyView(ctx.home, slug);
    const own = new Map(view.set.map((r) => [r.kind, r.level]));
    const kinds = AUTONOMY_KINDS.filter((k) => k !== ALL_KINDS).map((kind) => ({
      kind,
      level: own.get(kind) ?? view.base,
      set_here: own.has(kind),
    }));
    return {
      base: view.base,
      kinds,
      levels: AUTONOMY_LEVELS.map((level) => ({ level, what: AUTONOMY_WHAT[level] })),
      raises: view.raises.map((r) => ({
        kind: r.kind,
        from: r.from,
        to: r.to,
        confirmed: r.confirmed,
        next: `cardea value autonomy-set ${slug} ${r.kind} ${r.to}`,
      })),
      raise_after: RAISE_AFTER,
    };
  },
};

const autonomySetInput = z.strictObject({
  slug: slugField,
  /** A request kind, or `*` for every kind of this receptionist without its own level. */
  kind: z.enum(AUTONOMY_KINDS),
  level: z.enum(AUTONOMY_LEVELS),
});
const autonomySetOutput = z.strictObject({
  kind: z.enum(AUTONOMY_KINDS),
  from: autonomyLevelOutput,
  to: autonomyLevelOutput,
  changed: z.boolean(),
  next: z.string(),
});

const KIND_WORDS: Readonly<Record<AutonomyKind, string>> = {
  [ALL_KINDS]: 'requests of every kind',
  buy: 'requests to buy',
  hire: 'requests to hire you',
  partner: 'requests to partner',
  advice: 'requests for advice',
  pitch_to_us: 'sales pitches to you',
  other: 'other requests',
  unknown: 'requests it cannot place',
};

const autonomyLine = (slug: string, kind: AutonomyKind, level: AutonomyLevel) =>
  `When ${slug} hands out ${KIND_WORDS[kind]}: ${AUTONOMY_WHAT[level]}.`;

export const valueAutonomySetOperation: Operation<typeof autonomySetInput, typeof autonomySetOutput> = {
  name: 'value.autonomy.set',
  description:
    'Set the autonomy level of value assignments for one request kind of a receptionist, or * for every kind without its own: suggest, assistant_calls (the default) or assign_and_tell. Lowering works on every surface. Raising is a protected setting: over the API and MCP it only stores a pending approval, applied when a person approves it at the terminal (typing the code back) or, signed in, in the browser; at the CLI the person confirms it in an interactive terminal.',
  input: autonomySetInput,
  output: autonomySetOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  // A raise over what is in force now; when that cannot be read, it is one.
  approvalRequiredWhen: ({ slug, kind, level }, check) =>
    check === undefined ? level !== 'suggest' : isRaise(check.home, slug, kind, level),
  approvalRequiredWhenLabel: 'a level above the one in force for that kind',
  approvalSummary: byName(({ slug, kind, level }: z.infer<typeof autonomySetInput>) => autonomyLine(slug, kind, level)),
  confirm: {
    // Every level but `suggest` may be a raise; the CLI asks a person before it runs one.
    required: ({ level }) => level !== 'suggest',
    describe: ({ slug, kind, level }) => autonomyLine(slug, kind, level),
    scriptable: ({ level }) => level === 'suggest',
  },
  async handler(ctx, { slug, kind, level }) {
    // Over the API and MCP a raise never reaches here without an approval (the gate stores it); this is
    // the second wall. At the CLI the person confirmed it in an interactive terminal.
    const approved = ctx.approvalId !== undefined || ctx.via === 'cli';
    try {
      const result = await setAutonomy(ctx.home, {
        slug,
        kind,
        level,
        approved,
        ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }),
      });
      return { kind, ...result, next: `cardea value autonomy ${slug}` };
    } catch (error) {
      if (error instanceof AutonomyError) throw new OperationError(error.message);
      throw error;
    }
  },
};

export const VALUE_OPERATIONS = [
  valueRatingGetOperation,
  valueRatingsListOperation,
  valuePolicyGetOperation,
  valuePolicyProposeOperation,
  valuePolicyApplyOperation,
  valueFeedbackMarkOperation,
  valueSuggestionsListOperation,
  valueSuggestionConfirmOperation,
  valueSuggestionChangeOperation,
  valueSuggestionDropOperation,
  valueAutonomyShowOperation,
  valueAutonomySetOperation,
] as const;
