// Answering on or off in one go (PANT-3553). Answering needs three switches next to a public entry
// (docs/response-rules.md): the answer rules, the level `responding` and `response_rules.may_respond`.
// Settings used to flip only the last, so a receptionist made by an older version stayed silent with its
// facts approved. Switching on is approval-required (D41): one approval turns on whatever is still off and
// names each of those changes. Switching off sets `may_respond` false only, which narrows, and is confirmed.
import { z } from 'zod';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { ApprovalCheck, ChangeBy, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { requireTerminalApproval } from './knowledge.js';
import { answeringChanges, checkAnswering, isAnswering, switchOnAnswering } from './knowledge-answering.js';

const input = z.strictObject({ slug: slugField, state: z.enum(['on', 'off']) });
const output = z.strictObject({
  receptionist: z.string(),
  /** True when the receptionist answers callers now. */
  answering: z.boolean(),
  /** What this call switched, in plain words; empty when nothing had to change. */
  changed: z.array(z.string()),
  next: z.string(),
});

const changesLine = (slug: string, changes: readonly string[] | undefined): string => {
  if (changes === undefined) return `Switch on answering for ${slug}: whatever of its three switches is still off.`;
  if (changes.length === 0) return `Answering is on already for ${slug}; nothing changes.`;
  return `Switch on answering for ${slug}, so it answers callers from its public entries. This changes ${changes.length === 1 ? 'one setting' : `${changes.length} settings`}: ${changes.join('; ')}.`;
};

const by = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
  typedConfirmation: true,
});

async function summary(check: ApprovalCheck | undefined, slug: Slug): Promise<string> {
  return changesLine(slug, check === undefined ? undefined : await answeringChanges(check, slug));
}

export const settingsAnsweringOperation: Operation<typeof input, typeof output> = {
  name: 'settings.answering',
  description:
    'Switch answering on or off. On turns on, in one approval, whatever answering still needs (the answer rules, the level responding and response_rules.may_respond) and names each change; over the API and MCP it creates a pending approval. Off sets response_rules.may_respond false and is confirmed.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: (input) => input.state === 'on',
  approvalRequiredWhenLabel: 'state=on',
  approvalSummary: (input, check) =>
    input.state === 'on' ? summary(check, input.slug) : `Switch off answering for ${input.slug}.`,
  async precheck(check, input) {
    if (input.state !== 'on') return undefined;
    const can = await check.services.previewAnswerRules(check.home, { slug: input.slug, change: {} });
    return can.ok ? undefined : can.reason;
  },
  confirm: {
    required: () => true,
    describe: ({ slug, state }) =>
      state === 'on'
        ? `Switch on answering for ${slug}: it answers questions from its public entries, on calls, in meetings and in its connected channels.`
        : `Switch off answering for ${slug}: it answers nobody but you, on the Talk page.`,
    preview: async (ctx, { slug, state }) =>
      state === 'on' ? summary(ctx, slug) : 'Callers are no longer answered; nothing else changes.',
    // Switching on lets callers hear more, so it needs a person at the terminal; --yes may switch off only.
    scriptable: ({ state }) => state === 'off',
  },
  async handler(ctx, { slug, state }) {
    if (state === 'off') {
      const result = await ctx.services.setSetting(
        ctx.home,
        { slug, key: 'response_rules.may_respond', value: 'false' },
        by(ctx),
      );
      if (!result.ok) throw new OperationError(result.reason);
      const changed = result.changed ? ['may respond: on to off'] : [];
      return { receptionist: slug, answering: false, changed, next: `cardea settings rules show ${slug}` };
    }
    requireTerminalApproval(ctx, 'Switching on answering');
    await checkAnswering(ctx, slug);
    const changes = (await answeringChanges(ctx, slug)) ?? [];
    const answering = changes.length === 0 ? await isAnswering(ctx, slug) : await switchOnAnswering(ctx, slug);
    return {
      receptionist: slug,
      answering,
      changed: [...changes],
      next: answering ? `cardea knowledge list ${slug}` : `cardea settings rules show ${slug}`,
    };
  },
};
