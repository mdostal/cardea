// Tidying the conversations (PANT-4926). `calls.label` marks one `real`, `test` or `spam` (or clears the mark), and
// `calls.archive` takes one out of the list of conversations, or puts it back with `undo`. A conversation marked test
// or spam leaves the default list and its counts as the operator's own tests do; an archived one leaves every list but
// `archived`. Nothing is deleted: the call, its recording, notes and memory stay as they were. Both are ordinary
// writes (design section 8, C2): they change no rule, send nothing and read back no caller text, so they need `write`.
import { z } from 'zod';
import { CALL_LABELS } from '../../calls/conversations.js';
import type { LabelChange } from '../../calls/labels.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { receptionistOf } from './calls-judge.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

const stateOutput = z.strictObject({
  call_id: z.string(),
  label: z.enum(CALL_LABELS).nullable(),
  archived: z.boolean(),
  archived_at: z.string().nullable(),
  changed: z.boolean(),
});

async function change(ctx: OperationContext, named: Slug | undefined, id: string, what: LabelChange) {
  const slug = await receptionistOf(ctx, named);
  const records = await ctx.services.callRecords(ctx.home, slug);
  if (!records.changeLabel) throw new OperationError('Marking conversations is not available.');
  const result = await records.changeLabel(id, what, new Date().toISOString());
  if (result === undefined) throw new OperationError('No such call for this receptionist.');
  return {
    call_id: id,
    label: result.label,
    archived: result.archivedAt !== null,
    archived_at: result.archivedAt,
    changed: result.changed,
  };
}

const labelInput = z.strictObject({
  slug: slugField.optional(),
  id: recordIdField,
  /** `none` clears the mark. */
  label: z.enum([...CALL_LABELS, 'none']).describe('real, test or spam; none clears the mark'),
});

export const callsLabelOperation: Operation<typeof labelInput, typeof stateOutput> = {
  name: 'calls.label',
  description:
    'Mark a call, meeting or typed conversation real, test or spam, or clear the mark with none. Test and spam ones leave the default list of conversations and its counts and are listed under those types; nothing is deleted. Asking again changes nothing.',
  input: labelInput,
  output: stateOutput,
  slugArg: 'slug',
  scopes: ['write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  handler: (ctx, { slug, id, label }) => change(ctx, slug, id, { label: label === 'none' ? null : label }),
};

const archiveInput = z.strictObject({
  slug: slugField.optional(),
  id: recordIdField,
  /** Puts it back in the list instead. */
  undo: z.boolean().default(false).describe('put it back in the list'),
});

export const callsArchiveOperation: Operation<typeof archiveInput, typeof stateOutput> = {
  name: 'calls.archive',
  description:
    'Archive a call, meeting or typed conversation: it leaves every list of conversations but the archived one, and nothing is deleted. undo puts it back. Asking again changes nothing.',
  input: archiveInput,
  output: stateOutput,
  slugArg: 'slug',
  scopes: ['write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  handler: (ctx, { slug, id, undo }) => change(ctx, slug, id, { archived: !undo }),
};
