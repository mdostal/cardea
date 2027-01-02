// The live calls are in the running service (`cardea start`); the CLI and stdio MCP are other processes
// that hold none (PANT-2787). There a live-call or recording control is sent, as the same operation with
// the same input, to the operator API of the service on the same home, which runs and audits it. The
// confirmation was already given on the surface that asked, so it is sent along.
import type { z } from 'zod';
import { withUntrusted } from '../../control/untrusted.js';
import { OperationError, RefusedOperationError, ServiceOnlyError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';

/** What a control says when no service runs on the home. */
export const NOT_RUNNING =
  'Cardea is not running on this home, and only the running service holds live calls; run cardea start.';

/**
 * Runs `op` with `input` in the running service, for a process that has no live calls of its own.
 * Throws `ServiceOnlyError` with `none` when this process cannot ask a service at all. `limitMs` is how long it waits,
 * and `notRunning` what it says when no service runs (`NOT_RUNNING` unless given).
 */
export async function inRunningService<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(
  ctx: OperationContext,
  op: Operation<I, O>,
  input: z.output<I>,
  none: string,
  { limitMs, notRunning = NOT_RUNNING }: { limitMs?: number; notRunning?: string } = {},
): Promise<z.output<O>> {
  const ask = ctx.services.inService;
  if (ask === undefined) throw new ServiceOnlyError(none);
  const confirm = op.confirm?.required(input) ? { confirm: op.confirm.describe(input) } : {};
  let answer: Awaited<ReturnType<typeof ask>>;
  try {
    answer = await ask(ctx.home, op.name, { ...(input as Record<string, unknown>), ...confirm }, limitMs);
  } catch {
    throw new OperationError('The running Cardea service did not answer in time; run cardea status to see it.');
  }
  if (answer === undefined) throw new OperationError(notRunning);
  // The service answers a refusal or a failure in its own fixed words, never with outside text.
  if (!answer.ok) throw new RefusedOperationError(answer.reason);
  // Outside text comes back apart from the data, as the API gives it to any client; it is put back where it was.
  return op.output.parse(withUntrusted(answer.data, answer.untrusted));
}
