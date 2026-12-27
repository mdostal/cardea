// Install desk rules (S13.16, PANT-3239, D103), on the CLI, the operator API and MCP alike (D27):
//
//   desk.rules.show  the active revision: ordered rules, destinations, the default, and the open proposals
//   desk.rules.set   proposes a whole new rule list against a base revision. It never changes routing
//                    by itself: every surface only stores a pending approval, and only `cardea approve`
//                    with the one-time code typed back (D41, D93) applies it, after checking again that
//                    the base revision is still active and every destination is a receptionist here.
//
// Both need install authority: a token limited to some receptionists is refused (D10, D58).
import { z } from 'zod';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { INBOUND_TEXT_CAP } from '../../channels/text/limits.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { DESK_SIGNING_KEY, deskBridgeHelp } from '../../core/desk.js';
import {
  DESK_BACKLOG_MAX_LIMIT,
  type DeskBacklogRow,
  DeskCursorError,
  deskBacklogReport,
  listDeskBacklog,
} from '../../desk/backlog.js';
import {
  DESK_EVENT_TYPES,
  DESK_HOLD_REASONS,
  DESK_ITEM_STATES,
  DESK_PROVIDERS,
  type DeskItem,
  type DeskProvider,
  type DeskScreenResolution,
} from '../../desk/intake.js';
import { DESK_CATEGORIES, DESK_CLASSES, deskRuleSchema, deskRulesSchema } from '../../desk/rules.js';
import { DESK_INDEPENDENT_CHECKS, DESK_SCREEN_FINDINGS, DESK_UNSURE_REASONS } from '../../desk/screener.js';
import { applyDeskRules, checkDeskProposal, DeskRulesError, readDeskRules } from '../../desk/store.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import type { ApprovalCheck, Operation, OperationContext } from '../types.js';
import { receptionistNames } from './plain-words.js';

export const DESK_RULES_SET = 'desk.rules.set';

function requireInstallAuthority(ctx: OperationContext, operation: string): void {
  if (ctx.receptionists !== undefined) throw new ForbiddenOperationError(operation);
}

const pendingField = z.strictObject({ id: z.string(), summary: z.string(), expires_at: z.string() });

const showInput = z.strictObject({});
const showOutput = z.strictObject({
  /** 0 before any revision is approved: nothing is routed by the desk yet. */
  revision: z.number().int().min(0),
  rules: z.array(deskRuleSchema),
  default: z.string().nullable(),
  approved_at: z.string().nullable(),
  /** Proposals waiting for a person at the terminal; none of them routes anything yet. */
  pending: z.array(pendingField),
});

export const deskRulesShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'desk.rules.show',
  description:
    "Show this install's active desk rules: the revision, the ordered rules with their predicates, destination and category, the required default, and any proposals still waiting for approval.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    requireInstallAuthority(ctx, 'desk.rules.show');
    const active = await readDeskRules(ctx.home);
    const pending = await withApprovalsStore(ctx.home, (store) => store.listPending());
    return {
      revision: active.revision,
      rules: active.rules,
      default: active.default,
      approved_at: active.approvedAt,
      pending: pending
        .filter((p) => p.operation === DESK_RULES_SET)
        .map((p) => ({ id: p.id, summary: p.summary, expires_at: new Date(p.expiresAt).toISOString() })),
    };
  },
};

const setInput = z.strictObject({
  /** The revision this proposal was made against; it applies only while that one is still active. */
  base_revision: z.number().int().min(0),
  /** The whole new list and its default, in the shape `desk.rules.show` prints them. */
  proposal: deskRulesSchema,
});
const setOutput = z.strictObject({
  /** `pending` when proposed; `applied` when a person approved it at the terminal. */
  status: z.enum(['pending', 'applied']),
  /** The active revision after this call: unchanged while pending. */
  revision: z.number().int().min(0),
  pending_approval: pendingField.nullable(),
});

function setSummary(input: z.infer<typeof setInput>): string {
  const n = input.proposal.rules.length;
  return `Change who gets which message: ${n} rule${n === 1 ? '' : 's'}, and everything else goes to ${input.proposal.default} (in place of rule list ${input.base_revision}).`;
}

/** The same with the receptionist everything else goes to by its name. */
async function summaryByName(input: z.infer<typeof setInput>, check?: ApprovalCheck): Promise<string> {
  const nameOf = await receptionistNames(check, [input.proposal.default]);
  return setSummary({ ...input, proposal: { ...input.proposal, default: nameOf(input.proposal.default) as never } });
}

export const deskRulesSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: DESK_RULES_SET,
  description:
    'Propose a new desk rule list for this install against a base revision: ordered rules with exact predicates on source, sender flag, verdict, level id and class (categories scam, lead, reverse_call_check and other), one destination receptionist each, and a required default. Every surface only stores a pending approval; routing keeps the old revision until a person types the approval code back at the terminal.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  terminalCode: true,
  scopes: ['admin'],
  mutates: true,
  // No confirmation at the CLI: proposing changes nothing. The summary is what the approver reads.
  approvalSummary: summaryByName,
  confirm: { required: () => false, describe: setSummary, scriptable: false },
  async handler(ctx, input) {
    requireInstallAuthority(ctx, DESK_RULES_SET);
    if (ctx.approvalId === undefined) {
      // Proposed at the CLI: checked now so a wrong default or destination is said at once, then held.
      try {
        await checkDeskProposal(ctx.home, input.base_revision, input.proposal);
      } catch (error) {
        if (error instanceof DeskRulesError) throw new OperationError(error.message);
        throw error;
      }
      const summary = await summaryByName(input, ctx);
      const pending = await withApprovalsStore(ctx.home, (store) =>
        store.request({ operation: DESK_RULES_SET, input, summary, surface: ctx.via }),
      );
      return {
        status: 'pending',
        revision: input.base_revision,
        pending_approval: {
          id: pending.id,
          summary: pending.summary,
          expires_at: new Date(pending.expiresAt).toISOString(),
        },
      };
    }
    try {
      const applied = await applyDeskRules(ctx.home, {
        baseRevision: input.base_revision,
        rules: input.proposal,
        approvalId: ctx.approvalId,
      });
      return { status: 'applied', revision: applied.revision, pending_approval: null };
    } catch (error) {
      if (error instanceof DeskRulesError) {
        throw new RejectedApprovalError(error.code === 'stale' ? 'stale' : 'invalid', error.message);
      }
      throw error;
    }
  },
};

// ---------------------------------------------------------------------------------------------------------
// The shared LinkedIn intake (S13.17, PANT-3240): one install-wide connection, routed by the rules above.
//
//   desk.connection.show       the enrolled connection, or none
//   desk.connection.configure  enrolls or drains it; the signing key is typed at the terminal only (D41)
//   desk.intake                a signed arrival from the local reader (API only, loopback only)
//   desk.paste                 an arrival the operator pasted by hand
//   desk.item.show             one item's routing decision and its history
//
// Nothing here sends: every delivery is a held reply the operator copies and sends by hand. No input
// names a destination; only the approved rules do.
//
// S13.20 (PANT-3243) adds the call connection: one install line whose receptionist (the connection's
// account) asks the desk which receptionist answers each incoming call. It needs no key; the carrier's
// signature is checked by the line's own phone route before the desk is asked.

function deskService(ctx: OperationContext) {
  if (!ctx.services.desk) throw new RefusedOperationError('The desk is unavailable.');
  return ctx.services.desk;
}

const connectionField = z.strictObject({
  connection_id: z.string(),
  provider: z.enum(DESK_PROVIDERS),
  account: z.string(),
  generation: z.number().int().min(1),
  state: z.enum(['active', 'drained']),
  updated_at: z.string(),
});
type ConnectionField = z.infer<typeof connectionField>;
function connectionRow(c: {
  connectionId: string;
  provider: DeskProvider;
  account: string;
  generation: number;
  state: 'active' | 'drained';
  updatedAt: string;
}): ConnectionField {
  return {
    connection_id: c.connectionId,
    provider: c.provider,
    account: c.account,
    generation: c.generation,
    state: c.state,
    updated_at: c.updatedAt,
  };
}

/** The connections the operator enrolls here; a mail connection has no reader wired yet. */
const providerField = z.enum(['linkedin', 'call']).default('linkedin');
const connectionShowInput = z.strictObject({ provider: providerField });
const connectionShowOutput = z.strictObject({ connection: connectionField.nullable() });
export const deskConnectionShowOperation: Operation<typeof connectionShowInput, typeof connectionShowOutput> = {
  name: 'desk.connection.show',
  description:
    "Show this install's shared desk connection for a provider (linkedin by default, or call): its id, account, generation and state, or none when nothing is enrolled.",
  input: connectionShowInput,
  output: connectionShowOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { provider }) {
    requireInstallAuthority(ctx, 'desk.connection.show');
    const active = await deskService(ctx).connection(ctx.home, provider);
    return { connection: active ? connectionRow(active) : null };
  },
};

/** An operator's own label for the account, not an address: letters, digits and a few separators. */
const accountField = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/);
const configureInput = z.strictObject({
  mode: z.enum(['connect', 'disconnect']),
  /** For a call connection, the slug of the receptionist on the install line. */
  account: accountField.optional(),
  provider: providerField,
});
const MODE_WORDS = { connect: 'Connect', disconnect: 'Disconnect' } as const;
const configureOutput = z.strictObject({ connection: connectionField.nullable() });
export const deskConnectionConfigureOperation: Operation<typeof configureInput, typeof configureOutput> = {
  name: 'desk.connection.configure',
  description:
    "Enroll or drain one of this install's shared desk connections at the terminal. LinkedIn (the default) needs approved desk rules and a new signing key typed at the terminal; a new enrollment gets a new connection id, so messages signed for the old one are refused. A call connection names the receptionist on the install line as its account; that receptionist then asks the approved rules which receptionist answers each incoming call.",
  input: configureInput,
  output: configureOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  confirm: {
    required: () => true,
    scriptable: false,
    describe: ({ mode, provider }) =>
      `${MODE_WORDS[mode]} the shared ${provider === 'call' ? 'phone' : 'LinkedIn'} connection of this install.`,
  },
  terminalHelp: ({ mode, provider }) => (mode === 'connect' && provider !== 'call' ? deskBridgeHelp : undefined),
  terminalSecrets: ({ mode, provider }) =>
    mode === 'connect' && provider !== 'call'
      ? [{ name: DESK_SIGNING_KEY, label: 'Desk signing key', required: true }]
      : [],
  async handler(ctx, { mode, account, provider }) {
    requireInstallAuthority(ctx, 'desk.connection.configure');
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt')
      throw new RefusedOperationError('Confirm the desk connection at the terminal.');
    if (provider === 'call') {
      const result = await deskService(ctx).configureCalls(ctx.home, mode, account);
      return { connection: result ? connectionRow(result) : null };
    }
    const result = await deskService(ctx).configure(
      ctx.home,
      mode,
      account ?? 'linkedin',
      ctx.secrets?.get(DESK_SIGNING_KEY),
    );
    return { connection: result ? connectionRow(result) : null };
  },
};

const itemField = z.strictObject({
  id: z.string(),
  connection_id: z.string(),
  generation: z.number().int(),
  source: z.enum(DESK_PROVIDERS),
  revision: z.number().int(),
  state: z.enum(DESK_ITEM_STATES),
  rule: z.string().nullable(),
  destination: z.string().nullable(),
  category: z.enum(DESK_CATEGORIES).nullable(),
  class: z.enum([...DESK_CLASSES, 'unknown']).nullable(),
  verdict: z.enum(['clear', 'suspect']).nullable(),
  sender_flags: z.array(z.string()),
  hold_reason: z.enum(DESK_HOLD_REASONS).nullable(),
  reply_id: z.string().nullable(),
  /** For a call, the receptionist that answered it. */
  answer: z.string().nullable(),
  received_at: z.string(),
  updated_at: z.string(),
  /** S13.18: the screener that took a suspected item, its outcome and its one hand-off. */
  screener: z.string().nullable(),
  outcome: z.enum(['scam', 'unsure', 'vetted_real']).nullable(),
  handoffs: z.number().int().min(0).max(1),
  clarifications: z.number().int().min(0),
  question_id: z.string().nullable(),
  notice_id: z.string().nullable(),
});
function itemRow(item: DeskItem): z.infer<typeof itemField> {
  return {
    id: item.id,
    connection_id: item.connectionId,
    generation: item.generation,
    source: item.source,
    revision: item.revision,
    state: item.state,
    rule: item.rule,
    destination: item.destination,
    category: item.category,
    class: item.class,
    verdict: item.verdict,
    sender_flags: item.senderFlags,
    hold_reason: item.holdReason,
    reply_id: item.replyId,
    answer: item.answer,
    received_at: item.receivedAt,
    updated_at: item.updatedAt,
    screener: item.screener,
    outcome: item.outcome,
    handoffs: item.handoffs,
    clarifications: item.clarifications,
    question_id: item.questionId,
    notice_id: item.noticeId,
  };
}
const arrivalOutput = z.strictObject({ item: itemField, duplicate: z.boolean() });

const deskMessage = z.strictObject({
  connection_id: z.string().regex(/^dc_[a-f0-9]{32}$/),
  source: z.literal('linkedin'),
  sender: z.string().min(1).max(2048).regex(/^\S+$/),
  name: z
    .string()
    .min(1)
    .max(128)
    .refine((s) => !!s.trim()),
  text: z
    .string()
    .min(1)
    .max(INBOUND_TEXT_CAP)
    .refine((s) => !!s.trim()),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  timestamp: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export const deskIntakeOperation: Operation<typeof deskMessage, typeof arrivalOutput> = {
  name: 'desk.intake',
  description:
    "Accept one signed LinkedIn message from this install's local desk reader. The desk routes it once by the approved rules and the destination holds a reply for manual sending; a repeat of the same message id is the same item.",
  input: deskMessage,
  output: arrivalOutput,
  surfaces: { cli: false, api: true, mcp: false },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, message) {
    requireInstallAuthority(ctx, 'desk.intake');
    const result = await deskService(ctx).intake(ctx.home, message);
    return { item: itemRow(result.item), duplicate: result.duplicate };
  },
};

const pasteInput = z.strictObject({
  profile: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => !!normaliseProfile(value), 'Use a linkedin.com/in/ profile address.'),
  name: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(INBOUND_TEXT_CAP),
  /** The same submission id is the same item: a retried paste is never routed twice. */
  submission: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
});
export const deskPasteOperation: Operation<typeof pasteInput, typeof arrivalOutput> = {
  name: 'desk.paste',
  description:
    "Route one LinkedIn message the operator pasted through this install's desk. The approved rules pick the receptionist, which holds a reply for manual sending; the same paste, or the same submission id, is the same item.",
  input: pasteInput,
  output: arrivalOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    requireInstallAuthority(ctx, 'desk.paste');
    const result = await deskService(ctx).paste(ctx.home, input);
    return { item: itemRow(result.item), duplicate: result.duplicate };
  },
};

const itemShowInput = z.strictObject({ id: z.string().regex(/^di_[a-f0-9]{32}$/) });
const itemShowOutput = z.strictObject({
  item: itemField,
  events: z.array(
    z.strictObject({
      seq: z.number().int(),
      type: z.enum(DESK_EVENT_TYPES),
      actor: z.enum(['router', 'screener', 'operator']),
      reason: z.string().nullable(),
      at: z.string(),
    }),
  ),
});
export const deskItemShowOperation: Operation<typeof itemShowInput, typeof itemShowOutput> = {
  name: 'desk.item.show',
  description:
    'Show one desk item: its connection, rules revision, matched rule, destination, category, class, verdict, sender flags, state, hold reason, reply id, the answering receptionist for a call, and its history of routing events. The message text itself is not kept here once delivered.',
  input: itemShowInput,
  output: itemShowOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { id }) {
    requireInstallAuthority(ctx, 'desk.item.show');
    const found = await deskService(ctx).item(ctx.home, id);
    if (!found) throw new RefusedOperationError('No such desk item.');
    return {
      item: itemRow(found.item),
      events: found.events.map((e) => ({ seq: e.seq, type: e.type, actor: e.actor, reason: e.reason, at: e.at })),
    };
  },
};

const resolveInput = z.strictObject({
  id: z.string().regex(/^di_[a-f0-9]{32}$/),
  /** What your own check found. */
  finding: z.enum(DESK_SCREEN_FINDINGS),
  /** How you checked, for `confirmed`: never a number, address or link from the message itself. */
  check: z.enum(DESK_INDEPENDENT_CHECKS).optional(),
  /** Why it stays open, for `unconfirmed`. */
  reason: z.enum(DESK_UNSURE_REASONS).optional(),
});
export const deskScreenResolveOperation: Operation<typeof resolveInput, typeof itemShowOutput> = {
  name: 'desk.screen.resolve',
  description:
    'Record your own check of a suspected desk item. `impersonation` quarantines and reports it; `unconfirmed` keeps it held as unsure; `confirmed` with how you checked hands it once to the receptionist the approved rules give a clear item, with a private note, and drafts a thank-you for the sender. Nothing is sent: every reply waits for you to copy and send.',
  input: resolveInput,
  output: itemShowOutput,
  surfaces: { cli: true, api: true, mcp: false },
  installWide: true,
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    requireInstallAuthority(ctx, 'desk.screen.resolve');
    if (input.finding === 'confirmed' && input.check === undefined)
      throw new RefusedOperationError(
        'Say how you checked: published_directory, contact_on_file or in_person. Details from the message never count.',
      );
    const resolution: DeskScreenResolution = {
      finding: input.finding,
      ...(input.check === undefined ? {} : { check: input.check }),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    };
    const found = await deskService(ctx).resolve(ctx.home, input.id, resolution);
    return {
      item: itemRow(found.item),
      events: found.events.map((e) => ({ seq: e.seq, type: e.type, actor: e.actor, reason: e.reason, at: e.at })),
    };
  },
};

// S13.19 (PANT-3242, G5): the install backlog, one row per desk item folded from its own events, and the
// install daily report from the same fold at a fixed cutoff. Install authority only: a paired browser or a
// token limited to some receptionists sees neither the rows nor the counts (D10, D58). Every receptionist's
// own daily report stays as it is; this rollup is never sent to anyone.
const stepField = z.strictObject({
  seq: z.number().int(),
  type: z.enum(DESK_EVENT_TYPES),
  actor: z.enum(['router', 'screener', 'operator']),
  reason: z.string().nullable(),
  at: z.string(),
});
const backlogRowField = z.strictObject({
  id: z.string(),
  source: z.literal('linkedin'),
  rule: z.string().nullable(),
  revision: z.number().int(),
  category: z.enum(DESK_CATEGORIES).nullable(),
  receptionist: z.string().nullable(),
  outcome: z.enum(['scam', 'unsure', 'vetted_real']).nullable(),
  status: z.enum(DESK_ITEM_STATES),
  hold_reason: z.enum(DESK_HOLD_REASONS).nullable(),
  waiting: z.boolean(),
  failed: z.boolean(),
  received_at: z.string(),
  updated_at: z.string(),
  timeline: z.array(stepField),
});
function backlogRow(row: DeskBacklogRow): z.infer<typeof backlogRowField> {
  return {
    id: row.id,
    source: row.source,
    rule: row.rule,
    revision: row.revision,
    category: row.category,
    receptionist: row.receptionist,
    outcome: row.outcome,
    status: row.status,
    hold_reason: row.holdReason,
    waiting: row.waiting,
    failed: row.failed,
    received_at: row.receivedAt,
    updated_at: row.updatedAt,
    timeline: row.timeline,
  };
}
const backlogFilter = {
  /** Only items of this category. */
  category: z.enum(DESK_CATEGORIES).optional(),
  /** Only items waiting on you (true) or only the others (false). */
  waiting: z.boolean().optional(),
  /** The `next` cursor of the previous page. */
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(DESK_BACKLOG_MAX_LIMIT).optional(),
};
async function cursorSafe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DeskCursorError) throw new RefusedOperationError(error.message);
    throw error;
  }
}

const backlogListInput = z.strictObject(backlogFilter);
const backlogListOutput = z.strictObject({ items: z.array(backlogRowField), next: z.string().nullable() });
export const deskBacklogListOperation: Operation<typeof backlogListInput, typeof backlogListOutput> = {
  name: 'desk.backlog.list',
  description:
    'List the install desk backlog in receipt order: one row per item with its source, id, fired rule and revision, category, current receptionist, outcome, status, whether it waits on you, and its timeline of who did what, why and when. Filter by category and, separately, by waiting; page with `next`. Needs install authority.',
  input: backlogListInput,
  output: backlogListOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, input) {
    requireInstallAuthority(ctx, 'desk.backlog.list');
    const found = await cursorSafe(() => listDeskBacklog(ctx.home, input));
    return { items: found.items.map(backlogRow), next: found.next };
  },
};

const dayField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const backlogReportInput = z.strictObject({ day: dayField.optional(), ...backlogFilter });
const backlogReportOutput = z.strictObject({
  day: z.string(),
  start: z.string(),
  cutoff: z.string(),
  totals: z.strictObject({
    items: z.number().int(),
    categories: z.strictObject({
      scam: z.number().int(),
      lead: z.number().int(),
      reverse_call_check: z.number().int(),
      other: z.number().int(),
      unrouted: z.number().int(),
    }),
    waiting: z.number().int(),
  }),
  items: z.array(backlogRowField),
  next: z.string().nullable(),
});
export const deskBacklogReportOperation: Operation<typeof backlogReportInput, typeof backlogReportOutput> = {
  name: 'desk.backlog.report',
  description:
    'The install desk report for one UTC date (default yesterday): every item that arrived or changed that day and every item still waiting at its end, once each, as the backlog shows them at that cutoff, with totals per category and a separate waiting count. Same filters and paging as desk.backlog.list. Needs install authority; no receptionist report changes.',
  input: backlogReportInput,
  output: backlogReportOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { day, ...filter }) {
    requireInstallAuthority(ctx, 'desk.backlog.report');
    const date = day ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    let report: Awaited<ReturnType<typeof deskBacklogReport>>;
    try {
      report = await cursorSafe(() => deskBacklogReport(ctx.home, date, filter));
    } catch (error) {
      if (error instanceof RangeError) throw new RefusedOperationError('Give a real date as YYYY-MM-DD.');
      throw error;
    }
    return { ...report, items: report.items.map(backlogRow) };
  },
};

export const DESK_OPERATIONS = [
  deskRulesShowOperation,
  deskRulesSetOperation,
  deskConnectionShowOperation,
  deskConnectionConfigureOperation,
  deskIntakeOperation,
  deskPasteOperation,
  deskItemShowOperation,
  deskScreenResolveOperation,
  deskBacklogListOperation,
  deskBacklogReportOperation,
] as const;
