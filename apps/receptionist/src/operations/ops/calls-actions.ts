// `calls.actions.send` (PANT-3400): the operator sends the action items of a call's notes on through the
// dispatch connection, to the signed webhook a person approved at the terminal (`dispatch.webhook.set`),
// where a pipeline can make tickets of them. The items carry caller words, so it needs read_sensitive;
// it only goes to that one approved address, so it needs no approval of its own.
import { z } from 'zod';
import { asAction } from '../../calls/action-items.js';
import type { CallNotes } from '../../calls/notes.js';
import { sendCallActions } from '../../dispatch/call-actions.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation } from '../types.js';
import { receptionistOf } from './calls-judge.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

const index = z.number().int().min(0).max(119);
const input = z.strictObject({
  id: recordIdField,
  slug: slugField.optional(),
  /** The places of the items in the notes (0 is the first); all of them when left out. */
  actions: z
    .union([z.array(index).min(1).max(120), z.string().trim().min(1).max(200)])
    .optional()
    .describe(
      'the action items to send by their place in the notes, 0 first (comma-separated on the CLI); all when left out',
    ),
});
const output = z.strictObject({ call_id: z.string(), sent: z.number().int(), to: z.string(), delivery: z.string() });

function placesOf(value: z.infer<typeof input>['actions']): number[] | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return [...new Set(value)].sort((a, b) => a - b);
  const parts = value.split(',').map((part) => part.trim());
  const places = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
  if (places.some((n) => !Number.isInteger(n) || n > 119)) {
    throw new OperationError('actions is a comma-separated list of item places, 0 first, such as 0,2.');
  }
  return [...new Set(places)].sort((a, b) => a - b);
}

export const callsActionsSendOperation: Operation<typeof input, typeof output> = {
  name: 'calls.actions.send',
  description:
    "Send the action items of a call's notes (all, or the ones named by place) to the receptionist's signed dispatch webhook, where a pipeline can make tickets of them. The item texts and the words used go under untrusted. Requires read_sensitive and a webhook set with dispatch.webhook.set.",
  input,
  output,
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  async handler(ctx, { slug: named, id, actions: chosen }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.actions.send needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const places = placesOf(chosen);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const row = await records.notes?.(id);
    if (!row) {
      if (!(await records.getCall(id))) throw new OperationError('No such call for this receptionist.');
      throw new OperationError('This call has no notes, so there are no action items to send.');
    }
    if (row.state !== 'written' || !row.result) {
      throw new OperationError(
        row.state === 'waiting'
          ? 'The notes of this call are still being written; try again in a minute.'
          : 'The notes of this call could not be written.',
      );
    }
    // The item rows (PANT-3658) hold Circleback's items too; the stored value only where rows are not kept.
    const items = records.actionItems
      ? (await records.actionItems(id)).map((item) => ({ index: item.index, action: asAction(item) }))
      : (JSON.parse(row.result) as CallNotes).actions.map((action, place) => ({ index: place, action }));
    const picked = places === undefined ? items : places.map((place) => items.find((item) => item.index === place));
    if (picked.length === 0) throw new OperationError('This call has no action items to send.');
    if (picked.some((item) => item === undefined)) {
      throw new OperationError(
        `This call has ${items.length} action items, numbered 0 to ${items.length - 1}; see cardea calls items --id ${id}.`,
      );
    }
    const file = await openReceptionistFile(ctx.home, slug);
    try {
      const result = await sendCallActions(file.store, {
        slug,
        callId: id,
        actions: picked as typeof items,
        fetch: ctx.services.dispatch?.fetch ?? fetch,
        now: ctx.services.dispatch?.now?.() ?? new Date(),
      });
      if (!result.ok) {
        throw new OperationError(
          {
            no_webhook: `There is no dispatch webhook for ${slug}; a person sets one at the terminal with cardea dispatch webhook set ${slug} <url>.`,
            bad_address: `The dispatch webhook address of ${slug} is not one Cardea posts to; set it again with cardea dispatch webhook set.`,
            failed: `The dispatch webhook did not take the action items${result.detail ? ` (${result.detail})` : ''}; nothing was retried, send them again.`,
          }[result.reason],
        );
      }
      return { call_id: id, sent: picked.length, to: result.to, delivery: result.delivery };
    } finally {
      await file.close();
    }
  },
};
