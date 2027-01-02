// The dispatch and outcome operations (PANT-2939, S13.10, D27, D41, D86-D88): a pipeline product hands
// a receptionist in an outbound role an approved list of people (`dispatch.submit`), the receptionist
// works it on its own connection under that connection's autonomy mode, and the pipeline reads back
// what happened (`outcomes.list`) or receives it on a signed webhook.
//
// - `dispatch.submit` is approval-required: over the API and MCP it only creates a pending approval,
//   and the lists stored and the drafts made come when a person approves it at the terminal. (S13.9
//   lets an operator let one kind of dispatch through; until then every one waits.) Approval authorizes calls immediately.
//   For text the drafts are held, and each is sent only by the approval of that one item
//   (`replies.approve`, PANT-2940) or by the operator in the mailbox or on LinkedIn.
// - Names, addresses, the reason, the wording, the context packet and every note came from outside:
//   the output marks them untrusted, so the API and MCP return them in the `untrusted` envelope.
// - `dispatch.one_pager` (PANT-3326) is the operator's own dispatch of one: an email asking someone
//   who wants to partner for a one-pager. It is not approval-required because it only holds a draft;
//   the draft is sent by its own approval, as every dispatch draft is.
// - No pipeline text reaches a model. A draft is the operator-approved wording with a name in it.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { onePagerList } from '../../dispatch/one-pager.js';
import { withDispatch } from '../../dispatch/open.js';
import { type DispatchEngine, NOTES_MAX } from '../../dispatch/service.js';
import {
  clearWebhook,
  type DispatchRow,
  getDispatch,
  getItem,
  getWebhook,
  isOpen,
  type OutcomeRow,
  setWebhook,
} from '../../dispatch/store.js';
import {
  DISPATCH_CHANNELS,
  DISPATCH_ID,
  dispatchList,
  ITEM_ID,
  ITEM_STATES,
  normaliseAddress,
  OUTCOME_KINDS,
  RECORDED_OUTCOMES,
  SKIP_REASONS,
} from '../../dispatch/types.js';
import { webhookUrl } from '../../dispatch/webhook.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import type { Store } from '../../store/sqlite.js';
import { dispatchSettings } from '../dispatch-settings.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName, connectionName } from './plain-words.js';
import { limitField } from './records.js';

function withEngine<T>(
  ctx: OperationContext,
  slug: z.infer<typeof slugField>,
  fn: (engine: DispatchEngine, store: Store) => Promise<T>,
): Promise<T> {
  return withDispatch(ctx.home, slug, ctx.services.dispatch ?? {}, dispatchSettings, fn);
}

const dispatchId = z.string().regex(DISPATCH_ID, 'a dispatch id, from cardea dispatch list');
const itemId = z.string().regex(ITEM_ID, 'a person id, from cardea dispatch show');
const counts = z.strictObject(
  Object.fromEntries(ITEM_STATES.map((s) => [s, z.number().int()])) as Record<
    (typeof ITEM_STATES)[number],
    z.ZodNumber
  >,
);

const dispatchRow = z.strictObject({
  id: z.string(),
  source: z.string(),
  list_ref: z.string().nullable(),
  channel: z.enum(DISPATCH_CHANNELS),
  connection: z.string(),
  state: z.enum(['open', 'done', 'cancelled']),
  submitted_via: z.string(),
  created_at: z.string(),
  cancelled_at: z.string().nullable(),
  people: z.number().int(),
  counts,
  reason: untrusted(z.string(), { source: 'party' }),
});

async function presentDispatch(
  engine: DispatchEngine,
  store: Store,
  d: DispatchRow,
): Promise<z.infer<typeof dispatchRow>> {
  const byState = await engine.counts(d.id);
  const full = Object.fromEntries(ITEM_STATES.map((s) => [s, byState[s] ?? 0])) as z.infer<typeof counts>;
  return {
    id: d.id,
    source: d.source,
    list_ref: d.listRef === '' ? null : d.listRef,
    channel: d.channel,
    connection: d.connection,
    state: d.cancelledAt !== null ? 'cancelled' : (await isOpen(store, d)) ? 'open' : 'done',
    submitted_via: d.submittedVia,
    created_at: d.createdAt,
    cancelled_at: d.cancelledAt,
    people: Object.values(full).reduce((a, b) => a + b, 0),
    counts: full,
    reason: d.reason,
  };
}

const workReport = z.strictObject({
  drafted: z.number().int(),
  follow_ups: z.number().int(),
  skipped: z.number().int(),
  waiting: z.number().int(),
  sent: z.number().int(),
  webhook_delivered: z.number().int(),
  webhook_failed: z.number().int(),
});
type Report = Awaited<ReturnType<DispatchEngine['work']>>;
const presentReport = (r: Report): z.infer<typeof workReport> => ({
  drafted: r.drafted,
  follow_ups: r.followUps,
  skipped: r.skipped,
  waiting: r.waiting,
  sent: r.sent,
  webhook_delivered: r.webhook.delivered,
  webhook_failed: r.webhook.failed,
});

// --- dispatch.submit -------------------------------------------------------------------------

const submitInput = z.strictObject({ slug: slugField, list: dispatchList });
const submitOutput = z.strictObject({
  receptionist: z.string(),
  dispatch: z.string(),
  created: z.boolean(),
  people: z.number().int(),
  work: workReport,
  next: z.string(),
});

const peopleOf = (list: z.infer<typeof dispatchList>) =>
  `${list.people.length} ${list.people.length === 1 ? 'person' : 'people'}`;

/** What proves this is the list that was read: the hash of all of it for calls, of the wording for drafts. */
const listCode = (list: z.infer<typeof dispatchList>): string =>
  list.channel === 'call'
    ? `List SHA-256 ${createHash('sha256').update(JSON.stringify(list)).digest('hex')}.`
    : `Wording SHA-256 ${createHash('sha256').update(list.wording).digest('hex')}.`;

const submitText = ({ slug, list }: z.infer<typeof submitInput>): string =>
  list.channel === 'call'
    ? `Let ${slug} call ${peopleOf(list)} from ${list.source}. Each call is paid, and calling starts as soon as Cardea runs.`
    : `Have ${slug} write to ${peopleOf(list)} from ${list.source}, ${list.channel === 'email' ? 'by email' : `on ${list.channel === 'linkedin' ? 'LinkedIn' : list.channel}`}${list.connection === undefined ? '' : ` through ${connectionName(list.connection)}`}. Each message waits for your approval first; nothing is sent now.`;

export const dispatchSubmitOperation: Operation<typeof submitInput, typeof submitOutput> = {
  name: 'dispatch.submit',
  description:
    'Hand a receptionist in an outbound role an approved list of people to message: the pipeline product, the channel, the reason, the operator-approved wording and a context packet. A person has to approve it at a terminal; over the API and MCP this creates a pending approval. For calls approval authorizes immediate dialing from this receptionist’s Plivo number. For text approval stores the list and holds one draft per person on the receptionist’s own connection, as its autonomy mode allows; nothing is sent until that one draft is approved. Resubmitting the same list_ref changes nothing.',
  input: submitInput,
  output: submitOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalSummary: byName(submitText),
  approvalDetails: ({ list }) => [listCode(list)],
  confirm: {
    required: () => true,
    scriptable: false,
    describe: (input) => `${submitText(input)} ${listCode(input.list)}`,
  },
  async handler(ctx, { slug, list }) {
    return withEngine(ctx, slug, async (engine) => {
      const made = await engine.submit(list, ctx.via);
      if (!made.ok) throw new RefusedOperationError(made.reason);
      const report = await engine.work();
      // A CLI process holds no mail connection: ask the running service to draft what is waiting.
      if (report.waiting > 0) await ctx.services.dispatch?.nudge?.(ctx.home, slug).catch(() => false);
      return {
        receptionist: slug,
        dispatch: made.dispatch.id,
        created: made.created,
        people: made.people,
        work: presentReport(report),
        next: `cardea dispatch show ${slug} ${made.dispatch.id}`,
      };
    });
  },
};

// --- dispatch.one_pager ----------------------------------------------------------------------

const onePagerInput = z.strictObject({
  slug: slugField,
  to: z
    .string()
    .trim()
    .max(320)
    .refine((v) => normaliseAddress('email', v) !== undefined, 'an email address')
    .describe('the email address of the person who wants to partner'),
  name: z.string().trim().min(1).max(80).optional().describe('their name, for the greeting'),
  connection: z
    .string()
    .max(96)
    .optional()
    .describe('the receptionist’s own mail connection, such as channel.gmail:work; default channel.gmail'),
  subject: z.string().trim().min(1).max(200).optional().describe('your own subject line instead of the default'),
  wording: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional()
    .describe('your own wording instead of the default; {name} becomes their name'),
});
const onePagerOutput = z.strictObject({
  receptionist: z.string(),
  dispatch: z.string(),
  person: z.string(),
  /** `drafted`: the draft is held. `queued`: the running service holds it next. `skipped`: see skip_reason. */
  state: z.enum(ITEM_STATES),
  skip_reason: z.enum(SKIP_REASONS).nullable(),
  /** The held reply with the draft: approve it with `cardea replies approve`. */
  reply: z.string().nullable(),
  send: z.enum(['on_approval', 'by_hand']).nullable(),
  next: z.string(),
});

export const dispatchOnePagerOperation: Operation<typeof onePagerInput, typeof onePagerOutput> = {
  name: 'dispatch.one_pager',
  description:
    'Ask someone who wants to partner for a one-pager by email (PANT-3315). It holds one draft on the receptionist’s own mail connection, a dispatch of one person from partner_intake, in your wording or a default one. Nothing is sent: the draft leaves only when you approve it with cardea replies approve, or send it from the mailbox, and only as the connection’s autonomy mode allows. Someone already being worked or left to another tool is skipped.',
  input: onePagerInput,
  output: onePagerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, connection }) =>
      `Hold a draft email from ${slug} on ${connection ?? 'channel.gmail'} asking for a partner one-pager. Nothing is sent until you approve the draft.`,
  },
  async handler(ctx, { slug, ...request }) {
    const list = dispatchList.safeParse(onePagerList(request));
    if (!list.success) throw new RefusedOperationError(list.error.issues[0]?.message ?? 'The request is not valid.');
    return withEngine(ctx, slug, async (engine) => {
      const made = await engine.submit(list.data, ctx.via);
      if (!made.ok) throw new RefusedOperationError(made.reason);
      const report = await engine.work();
      // A CLI process holds no mail connection: ask the running service to draft what is waiting.
      if (report.waiting > 0) await ctx.services.dispatch?.nudge?.(ctx.home, slug).catch(() => false);
      const [item] = await engine.items(made.dispatch.id);
      if (item === undefined) throw new OperationError('The request was stored without a person.');
      return {
        receptionist: slug,
        dispatch: made.dispatch.id,
        person: item.id,
        state: item.state,
        skip_reason: item.skipReason,
        reply: item.replyId,
        send: item.send,
        next:
          item.replyId !== null
            ? `cardea replies show ${slug} ${item.replyId}`
            : `cardea dispatch show ${slug} ${made.dispatch.id}`,
      };
    });
  },
};

// --- dispatch.list / show / cancel / work ----------------------------------------------------

const listInput = z.strictObject({ slug: slugField, limit: limitField });
const listOutput = z.strictObject({ dispatches: z.array(dispatchRow) });

export const dispatchListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'dispatch.list',
  description:
    'List the dispatches a receptionist took, newest first: pipeline, channel, connection, how many people are in each state, and whether it is open, done or cancelled.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, { slug, limit }) =>
    withEngine(ctx, slug, async (engine, store) => {
      await engine.sync();
      const rows = await engine.list(limit);
      return { dispatches: await Promise.all(rows.map((d) => presentDispatch(engine, store, d))) };
    }),
};

const person = z.strictObject({
  id: z.string(),
  ref: z.string(),
  name: untrusted(z.string(), { source: 'party' }).nullable(),
  address: untrusted(z.string(), { source: 'party' }),
  note: untrusted(z.string(), { source: 'party' }).nullable(),
  state: z.enum(ITEM_STATES),
  skip_reason: z.enum(SKIP_REASONS).nullable(),
  thread: untrusted(z.string(), { source: 'party' }).nullable(),
  /** The held reply holding the newest draft: approve it with `cardea replies approve`. */
  reply: z.string().nullable(),
  autonomy: z.string().nullable(),
  /** `on_approval`: Cardea sends the draft once you approve it. `by_hand`: you send it. */
  send: z.enum(['on_approval', 'by_hand']).nullable(),
  follow_ups_made: z.number().int(),
  drafted_at: z.string().nullable(),
  sent_at: z.string().nullable(),
  follow_up_due_at: z.string().nullable(),
  /** Why the check before sending holds this person back for now (s46-gate). */
  wait_reason: z.string().nullable(),
});

const showInput = z.strictObject({ slug: slugField, id: dispatchId });
const showOutput = z.strictObject({
  dispatch: dispatchRow.extend({
    subject: untrusted(z.string(), { source: 'party' }),
    wording: untrusted(z.string(), { source: 'party' }),
    follow_up: z
      .strictObject({
        after_days: z.number().int(),
        max: z.number().int(),
        wording: untrusted(z.string(), { source: 'party' }),
      })
      .nullable(),
    context: z.array(z.strictObject({ key: z.string(), value: untrusted(z.string(), { source: 'party' }) })),
  }),
  people: z.array(person),
});

const notFound = (slug: string) =>
  new OperationError(`There is no such dispatch for receptionist ${slug}; run cardea dispatch list ${slug}.`);

export const dispatchShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'dispatch.show',
  description:
    'Show one dispatch with each person in it: state, why they were skipped, the thread, the held reply with the draft, and whether Cardea sends it on approval or you send it by hand. The pipeline’s text comes back under untrusted.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, { slug, id }) =>
    withEngine(ctx, slug, async (engine, store) => {
      await engine.sync();
      const d = await engine.show(id);
      if (d === undefined) throw notFound(slug);
      const items = await engine.items(id);
      return {
        dispatch: {
          ...(await presentDispatch(engine, store, d)),
          subject: d.subject,
          wording: d.wording,
          follow_up:
            d.followUpAfterDays === null
              ? null
              : { after_days: d.followUpAfterDays, max: d.followUpMax, wording: d.followUpWording ?? d.wording },
          context: d.context.map(({ key, value }) => ({ key, value })),
        },
        people: items.map((i) => ({
          id: i.id,
          ref: i.ref,
          name: i.name,
          address: i.address,
          note: i.note,
          state: i.state,
          skip_reason: i.skipReason,
          thread: i.thread,
          reply: i.replyId,
          autonomy: i.autonomy,
          send: i.send,
          follow_ups_made: i.followUpsMade,
          drafted_at: i.draftedAt,
          sent_at: i.sentAt,
          follow_up_due_at: i.followUpDueAt,
          wait_reason: i.waitReason,
        })),
      };
    }),
};

const cancelInput = z.strictObject({ slug: slugField, id: dispatchId });
const cancelOutput = z.strictObject({ id: z.string(), cancelled: z.number().int(), dropped_drafts: z.number().int() });

export const dispatchCancelOperation: Operation<typeof cancelInput, typeof cancelOutput> = {
  name: 'dispatch.cancel',
  description:
    'Cancel a dispatch: people not yet messaged are cancelled, their waiting drafts are dropped in Cardea, and no follow-up is made. A Gmail draft stays in the mailbox for you to delete; Cardea will not send it. What was already sent stays sent.',
  input: cancelInput,
  output: cancelOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug, id }) =>
      `Cancel dispatch ${id} of ${slug}: nobody more is messaged, waiting drafts are dropped and no follow-up is made.`,
  },
  handler: (ctx, { slug, id }) =>
    withEngine(ctx, slug, async (engine) => {
      const result = await engine.cancel(id);
      if (!result.ok) throw notFound(slug);
      return { id, cancelled: result.cancelled, dropped_drafts: result.dropped };
    }),
};

const workInput = z.strictObject({ slug: slugField });

export const dispatchWorkOperation: Operation<typeof workInput, typeof workReport> = {
  name: 'dispatch.work',
  description:
    'Work a receptionist’s dispatches now: dial approved calls, hold drafts for the people still waiting, hold the follow-ups that are due, note which drafts were sent or dropped, and deliver outcomes to the webhook. The running service does this every minute; a process with no mail connection asks it to.',
  input: workInput,
  output: workReport,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, { slug }) => withEngine(ctx, slug, async (engine) => presentReport(await engine.work())),
};

// --- outcomes ---------------------------------------------------------------------------------

const outcomeRow = z.strictObject({
  /** The cursor: read again with `after` set to the last one you saw, and you miss none. */
  seq: z.number().int(),
  id: z.string(),
  kind: z.enum(OUTCOME_KINDS),
  at: z.string(),
  dispatch: z.string(),
  source: z.string(),
  list_ref: z.string().nullable(),
  /** The pipeline’s own id for the person. */
  person_ref: z.string(),
  person: z.string(),
  channel: z.enum(DISPATCH_CHANNELS),
  /** The thread the outcome is about, to open it in the inbox; null before one exists. */
  thread: z.strictObject({ connection: z.string(), id: untrusted(z.string(), { source: 'party' }) }).nullable(),
  /** A fixed word: why a person was skipped, or the autonomy mode a draft was made under. */
  detail: z.string().nullable(),
  notes: untrusted(z.string(), { source: 'party' }).nullable(),
  webhook: z.enum(['none', 'pending', 'delivered', 'failed']),
});

const outcomesInput = z.strictObject({
  slug: slugField,
  since: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'a date and time, such as 2026-12-18T09:00:00Z')
    .transform((v) => new Date(v).toISOString())
    .optional()
    .describe('only outcomes at or after this time'),
  after: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('only outcomes after this cursor (seq); what a pipeline reads from'),
  dispatch: dispatchId.optional(),
  kind: z.enum(OUTCOME_KINDS).optional(),
  limit: limitField,
});
const outcomesOutput = z.strictObject({
  outcomes: z.array(outcomeRow),
  /** Pass this as `after` next time. */
  cursor: z.number().int(),
});

async function presentOutcomes(store: Store, rows: readonly OutcomeRow[]) {
  const hook = await getWebhook(store);
  const out: z.infer<typeof outcomeRow>[] = [];
  for (const o of rows) {
    const d = await getDispatch(store, o.dispatchId);
    const item = await getItem(store, o.itemId);
    if (d === undefined || item === undefined) continue;
    out.push({
      seq: o.seq,
      id: o.id,
      kind: o.kind,
      at: o.at,
      dispatch: d.id,
      source: d.source,
      list_ref: d.listRef === '' ? null : d.listRef,
      person_ref: item.ref,
      person: item.id,
      channel: d.channel,
      thread: o.thread === null ? null : { connection: d.connection, id: o.thread },
      detail: o.detail,
      notes: o.notes,
      webhook:
        hook === undefined
          ? 'none'
          : o.deliveredAt !== null
            ? 'delivered'
            : o.deliveryAttempts >= 8
              ? 'failed'
              : 'pending',
    });
  }
  return out;
}

export const outcomesListOperation: Operation<typeof outcomesInput, typeof outcomesOutput> = {
  name: 'outcomes.list',
  description:
    'List what happened to the people of a receptionist’s dispatches, oldest first: dispatched, sent, replied, connected, voicemail, booked, opted_out, flagged_scam, handover_notes, skipped, cancelled. Each has the thread to open, the pipeline’s own person id and a cursor; read from the last cursor to miss none. Notes come back under untrusted.',
  input: outcomesInput,
  output: outcomesOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, { slug, since, after, dispatch, kind, limit }) =>
    withEngine(ctx, slug, async (engine, store) => {
      const rows = await engine.outcomes({ since, after, dispatchId: dispatch, kind, limit });
      const outcomes = await presentOutcomes(store, rows);
      return { outcomes, cursor: rows.at(-1)?.seq ?? after ?? 0 };
    }),
};

const recordInput = z.strictObject({
  slug: slugField,
  person: itemId,
  kind: z.enum(RECORDED_OUTCOMES),
  notes: z
    .string()
    .trim()
    .min(1)
    .max(NOTES_MAX)
    .optional()
    .describe('what the next person needs to know; required for handover_notes'),
  wait_until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('with handover_notes: the person asked to wait until this day (YYYY-MM-DD); no follow-up goes before it'),
});
const recordOutput = z.strictObject({
  person: z.string(),
  kind: z.enum(RECORDED_OUTCOMES),
  recorded: z.boolean(),
  state: z.enum(ITEM_STATES),
  /** Whether the shared contact check kept a no or a wait (PANT-4920); absent when none is chosen or it was not told. */
  contact_check: z.enum(['recorded', 'unknown_person', 'unreachable']).optional(),
});

export const outcomesRecordOperation: Operation<typeof recordInput, typeof recordOutput> = {
  name: 'outcomes.add',
  description:
    'Record what became of one person of a dispatch: booked, opted_out or flagged_scam (each closes the person, drops a waiting draft and stops follow-ups) or handover_notes (notes for a warm handover; with wait_until, they asked to wait until that day). A no (opted_out) or a wait is also told to the shared contact check when one is chosen. It only narrows what Cardea does, so it needs no approval.',
  input: recordInput,
  output: recordOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, { slug, person: id, kind, notes, wait_until }) =>
    withEngine(ctx, slug, async (engine) => {
      const result = await engine.record(id, kind, notes, wait_until);
      if (!result.ok) {
        const why = {
          not_found: `There is no such person for receptionist ${slug}; run cardea dispatch show ${slug} <dispatch>.`,
          final: 'That person was never messaged, so there is nothing to record.',
          notes_needed: 'handover_notes needs notes.',
          wait_needs_notes: 'wait_until goes with handover_notes: say in the notes what they asked.',
          wait_not_ahead: 'wait_until must be a day after today.',
        }[result.reason];
        throw new OperationError(why);
      }
      return {
        person: id,
        kind,
        recorded: result.outcome !== undefined,
        state: result.item.state,
        ...(result.contactCheck === undefined ? {} : { contact_check: result.contactCheck }),
      };
    }),
};

// --- the webhook ------------------------------------------------------------------------------

const showHookInput = z.strictObject({ slug: slugField });
const showHookOutput = z.strictObject({
  configured: z.boolean(),
  url: z.string().nullable(),
  /** `unshown`: the secret has not been shown yet; `cardea dispatch webhook secret` shows it once. */
  signing: z.enum(['none', 'unshown', 'shown']),
  pending: z.number().int(),
  failed: z.number().int(),
});

export const dispatchWebhookShowOperation: Operation<typeof showHookInput, typeof showHookOutput> = {
  name: 'dispatch.webhook.show',
  description:
    'Show whether outcomes go to a signed webhook: its address, whether its secret was shown yet, and how many outcomes wait to be delivered or gave up. The secret is never returned.',
  input: showHookInput,
  output: showHookOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      const hook = await getWebhook(file.store);
      const pending = await file.store.get<{ n: number }>(
        'SELECT count(*) AS n FROM dispatch_outcomes WHERE delivered_at IS NULL AND delivery_attempts < 8',
      );
      const failed = await file.store.get<{ n: number }>(
        'SELECT count(*) AS n FROM dispatch_outcomes WHERE delivered_at IS NULL AND delivery_attempts >= 8',
      );
      return {
        configured: hook !== undefined,
        url: hook?.url ?? null,
        signing: hook === undefined ? 'none' : hook.secretShownAt === null ? 'unshown' : 'shown',
        pending: hook === undefined ? 0 : (pending?.n ?? 0),
        failed: failed?.n ?? 0,
      };
    } finally {
      await file.close();
    }
  },
};

const setHookInput = z.strictObject({
  slug: slugField,
  url: z
    .string()
    .trim()
    .max(512)
    .refine((v) => webhookUrl(v) !== undefined, 'an https address (http only to this machine), with no password'),
});
const setHookOutput = z.strictObject({ url: z.string(), next: z.string() });

const webhookText = ({ slug, url }: z.infer<typeof setHookInput>): string =>
  `Tell ${new URL(url).origin} what becomes of everyone ${slug} writes to or calls (who replied, booked, opted out, and notes). Each message is signed with a new secret you are shown once.`;

export const dispatchWebhookSetOperation: Operation<typeof setHookInput, typeof setHookOutput> = {
  name: 'dispatch.webhook.set',
  description:
    'Send each outcome of a receptionist’s dispatches to this address, signed with a new secret. A person has to approve it at a terminal; over the API and MCP this creates a pending approval. The result holds no secret: a person shows it once with cardea dispatch webhook secret.',
  input: setHookInput,
  output: setHookOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(webhookText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: webhookText,
  },
  async handler(ctx, { slug, url }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      await setWebhook(file.store, url, ctx.via, ctx.services.dispatch?.now?.() ?? new Date());
      return { url, next: `cardea dispatch webhook secret ${slug}` };
    } finally {
      await file.close();
    }
  },
};

const clearHookOutput = z.strictObject({ cleared: z.boolean() });

export const dispatchWebhookClearOperation: Operation<typeof showHookInput, typeof clearHookOutput> = {
  name: 'dispatch.webhook.clear',
  description: 'Stop sending outcomes to the webhook and forget its secret. Outcomes stay readable with outcomes.list.',
  input: showHookInput,
  output: clearHookOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    scriptable: true,
    describe: ({ slug }) => `Stop sending the outcomes of ${slug}'s dispatches to the webhook and forget its secret.`,
  },
  async handler(ctx, { slug }) {
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      return { cleared: await clearWebhook(file.store) };
    } finally {
      await file.close();
    }
  },
};

export const DISPATCH_OPERATIONS = [
  dispatchSubmitOperation,
  dispatchOnePagerOperation,
  dispatchListOperation,
  dispatchShowOperation,
  dispatchCancelOperation,
  dispatchWorkOperation,
  outcomesListOperation,
  outcomesRecordOperation,
  dispatchWebhookShowOperation,
  dispatchWebhookSetOperation,
  dispatchWebhookClearOperation,
] as const;
