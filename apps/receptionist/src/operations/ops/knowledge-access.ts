// How an operation opens a receptionist's knowledge, apart from the knowledge operations themselves: a caller of
// this file loads neither the settings service nor the stores.
import { type KnowledgeAccess, KnowledgeRefusal } from '../../knowledge/service.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, OperationContext } from '../types.js';

/** Opens the knowledge of `slug`, runs `fn`, closes it; a knowledge refusal becomes a plain refusal. */
export async function withKnowledge<T>(
  ctx: ApprovalCheck,
  slug: Slug,
  fn: (knowledge: KnowledgeAccess) => Promise<T>,
): Promise<T> {
  if (ctx.services.knowledge === undefined) {
    throw new OperationError('Knowledge and contacts are not available in this process; run the cardea command.');
  }
  const knowledge = await ctx.services.knowledge(ctx.home, slug);
  try {
    return await fn(knowledge);
  } catch (error) {
    if (error instanceof KnowledgeRefusal) throw new RefusedOperationError(error.message);
    throw error;
  } finally {
    await knowledge.close();
  }
}

/** Approval-required changes run only once a person approved them at the terminal (D41). */
export function requireTerminalApproval(ctx: OperationContext, what: string): void {
  if (ctx.via === 'cli' && ctx.confirmedVia === 'prompt') return;
  throw new RefusedOperationError(
    `${what} is approval-required: a person approves it at the terminal (cardea approvals, or the cardea command at a terminal). Nothing was changed.`,
  );
}
