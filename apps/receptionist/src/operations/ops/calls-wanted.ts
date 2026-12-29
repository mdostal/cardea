// "Did you want this call?" (PANT-4179, s36-wanted): one press on a finished call, `yes`, `no` or `spam`, and
// `none` takes it back. It marks the caller, apart from `calls.review`, which marks the receptionist's work.
// A mark set over MCP is kept as set by an AI client, so a comparison of marks can leave it out.
// No mark changes how a later call is handled; it is read only here, by `calls.show` and by the conversation filters.
import { z } from 'zod';
import { type StoredWanted, WANTED_BY, WANTED_MARKS } from '../../calls/wanted.js';
import { OperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { recordIdField } from './records.js';

/** The kept mark as every surface returns it; `null` when the call is unmarked. */
export const wantedOutput = z
  .strictObject({
    mark: z.enum(WANTED_MARKS),
    set_by: z.enum(WANTED_BY),
    marked_at: z.string(),
    updated_at: z.string(),
  })
  .nullable();

export function formatWanted(wanted: StoredWanted | undefined | null): z.infer<typeof wantedOutput> {
  if (wanted === undefined || wanted === null) return null;
  return { mark: wanted.mark, set_by: wanted.by, marked_at: wanted.markedAt, updated_at: wanted.updatedAt };
}

/** Who pressed it: an MCP client is an AI client; the terminal, the browser and the API are a person. */
export function wantedSetter(ctx: OperationContext): 'person' | 'ai_client' {
  return surfaceOf(ctx) === 'mcp' ? 'ai_client' : 'person';
}

const WANTED_CHOICES = [...WANTED_MARKS, 'none'] as const;

const wantedInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  /** `yes`, `no` or `spam`; `none` takes the mark back. */
  mark: z.enum(WANTED_CHOICES),
});

const wantedResult = z.strictObject({
  call_id: z.string(),
  wanted: wantedOutput,
  /** False when the call already had this mark from the same kind of setter, or had none to take back. */
  changed: z.boolean(),
});

export const callsWantedOperation: Operation<typeof wantedInput, typeof wantedResult> = {
  name: 'calls.wanted',
  description:
    'Answer "Did you want this call?" on a finished call: yes, no or spam, or none to take the mark back. It marks the caller, not the receptionist (that is calls.review), and changes nothing about later calls.',
  input: wantedInput,
  output: wantedResult,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, mark }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    if (records.setWanted === undefined) {
      throw new OperationError(`Receptionist ${slug} cannot keep a mark on a call.`);
    }
    const saved = await records.setWanted(id, {
      mark: mark === 'none' ? null : mark,
      by: wantedSetter(ctx),
      at: new Date().toISOString(),
    });
    if (saved === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    return { call_id: id, wanted: formatWanted(saved.wanted), changed: saved.changed };
  },
};
