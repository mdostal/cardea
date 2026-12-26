// Switching on answering from public entries, shared by `knowledge.approve` (PANT-3284) and
// `knowledge.add` (PANT-3524, what a company does, said on the Talk page). Answering needs three
// switches next to a public entry (docs/response-rules.md); the settings service refuses each one
// without a person at the terminal or a person who approved it in the browser (D41, D110).
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { ChangeBy, OperationContext } from '../types.js';

const personAt = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
  typedConfirmation: true,
});

/** What switching on answering changes, for the person who is asked about it. */
export const answeringText = (slug: string): string =>
  `Switch on answering for ${slug}: it answers questions from its public entries, on calls, in meetings and in its connected channels.`;

/** Refuses, before anything changes, a receptionist that cannot answer. */
export async function checkAnswering(ctx: OperationContext, slug: Slug): Promise<void> {
  const can = await ctx.services.previewAnswerRules(ctx.home, { slug, change: {} });
  if (!can.ok) throw new OperationError(can.reason);
}

/** Turns on the three switches of answering; the settings service refuses each without a person at the terminal. */
export async function switchOnAnswering(ctx: OperationContext, slug: Slug): Promise<boolean> {
  const by = personAt(ctx);
  const steps = [
    () => ctx.services.setAnswerRules(ctx.home, { slug, change: {} }, by),
    () => ctx.services.setSetting(ctx.home, { slug, key: 'level', value: 'responding' }, by),
    () => ctx.services.setSetting(ctx.home, { slug, key: 'response_rules.may_respond', value: 'true' }, by),
  ];
  for (const step of steps) {
    const result = await step();
    if (!result.ok) throw new OperationError(result.reason);
  }
  return isAnswering(ctx, slug);
}

export const isAnswering = async (ctx: OperationContext, slug: Slug): Promise<boolean> => {
  const rules = await ctx.services.showAnswerRules?.(ctx.home, slug);
  return rules?.ok === true && rules.answering;
};
