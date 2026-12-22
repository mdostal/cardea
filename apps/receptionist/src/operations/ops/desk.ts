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
import { withApprovalsStore } from '../../control/approvals/store.js';
import { DESK_CATEGORIES, deskRuleSchema, deskRulesSchema } from '../../desk/rules.js';
import { applyDeskRules, checkDeskProposal, DeskRulesError, readDeskRules } from '../../desk/store.js';
import { ForbiddenOperationError, OperationError, RejectedApprovalError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';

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
  return `Replace desk rules revision ${input.base_revision} with ${n} rule${n === 1 ? '' : 's'} and the default ${input.proposal.default}.`;
}

export const deskRulesSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: DESK_RULES_SET,
  description: `Propose a new desk rule list for this install against a base revision: ordered rules with exact predicates on source, sender flag, verdict, level id and class (${DESK_CATEGORIES.join(', ')} as categories), one destination receptionist each, and a required default. Every surface only stores a pending approval; routing keeps the old revision until a person types the approval code back at the terminal.`,
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  installWide: true,
  class: 'approval_required',
  terminalCode: true,
  scopes: ['admin'],
  mutates: true,
  // No confirmation at the CLI: proposing changes nothing. The summary is what the approver reads.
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
      const pending = await withApprovalsStore(ctx.home, (store) =>
        store.request({ operation: DESK_RULES_SET, input, summary: setSummary(input), surface: ctx.via }),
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

export const DESK_OPERATIONS = [deskRulesShowOperation, deskRulesSetOperation] as const;
