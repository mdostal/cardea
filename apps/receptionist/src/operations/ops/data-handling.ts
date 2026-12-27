// What an operator holding other people's data must be able to do (m5-forget-export-retention): erase
// one person (`contacts.forget`), export the knowledge (`memory.export`) and run the retention sweep
// (`retention.run`). Erasing and exporting need a person at the terminal: over the API and MCP they only
// create a pending approval (plan section 4.12). Every result is counts, ids and fixed text.
import { z } from 'zod';
import type { DataHandlingAccess, PersonRef } from '../../data-handling/types.js';
import { DataHandlingRefusal } from '../../data-handling/types.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import { type Operation, type OperationContext, surfaceOf } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

const person = {
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ().-]{3,32}$/, 'must be a phone number, such as +15555550123')
    .optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  contact: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/, 'must be a contact id, as cardea calls show prints it')
    .optional(),
};

const named = (input: PersonRef): number =>
  [input.phone, input.email, input.contact].filter((value) => value !== undefined).length;

const refOf = (input: { [K in keyof PersonRef]: PersonRef[K] | undefined }): PersonRef => ({
  ...(input.phone !== undefined ? { phone: input.phone } : {}),
  ...(input.email !== undefined ? { email: input.email } : {}),
  ...(input.contact !== undefined ? { contact: input.contact } : {}),
});

const count = z.number().int().nonnegative();

async function withData<T>(
  ctx: OperationContext,
  slug: Slug,
  run: (data: DataHandlingAccess) => Promise<T>,
): Promise<T> {
  const open = ctx.services.dataHandling;
  if (open === undefined) throw new OperationError('This process has no access to the stored data of a receptionist.');
  try {
    const data = await open(ctx.home, slug);
    try {
      return await run(data);
    } finally {
      await data.close();
    }
  } catch (error) {
    if (error instanceof DataHandlingRefusal) throw new RefusedOperationError(error.message);
    throw error;
  }
}

const by = (ctx: OperationContext) => ({
  actor: ctx.actor,
  via: surfaceOf(ctx),
  ...(ctx.client === undefined ? {} : { client: ctx.client }),
  ...(ctx.tokenId === undefined ? {} : { tokenId: ctx.tokenId }),
});

// --- contacts.forget ---------------------------------------------------------------------------

const forgetInput = z.strictObject({ slug: slugField, ...person }).refine((input) => named(input as PersonRef) === 1, {
  message: 'name the person by exactly one of --phone, --email or --contact',
  path: ['phone'],
});

const forgetOutput = z.strictObject({
  receptionist: z.string(),
  found: z.boolean(),
  adapter: z.string(),
  erased: z.strictObject({
    people: count,
    knowledge: count,
    memory: count,
    calls: count,
    turns: count,
    events: count,
    messages: count,
    meetings: count,
    audit: count,
  }),
  recordings: z.strictObject({ deleted: count, held_by_provider_not_erased: count }),
  /** The provider's own ids of the recordings it still holds. */
  held_recording_ids: z.array(z.string()),
  notes: z.array(z.string()),
});

const forgetText = (input: z.infer<typeof forgetInput>): string =>
  `Erase the person with ${input.phone !== undefined ? `the number ${input.phone}` : input.email !== undefined ? `the address ${input.email}` : `the contact id ${input.contact}`} from ${input.slug}: their contact, remembered calls, transcripts, messages${input.email === undefined ? ' and recordings' : ', recordings and the meetings they organised'}. It cannot be undone.`;

export const contactsForgetOperation: Operation<typeof forgetInput, typeof forgetOutput> = {
  name: 'contacts.forget',
  description:
    'Erase one person everywhere this receptionist stores them: contact, remembered calls, calls with transcripts and events, messages, recordings and, when named by email, the meetings they organised. It cannot be undone.',
  input: forgetInput,
  output: forgetOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(forgetText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: forgetText,
    preview: (ctx, input) =>
      withData(ctx, input.slug, async (data) => {
        const found = await data.count(refOf(input));
        return `Found: ${found.people} contact(s), ${found.knowledge} knowledge record(s), ${found.memory} remembered record(s), ${found.calls} call(s) with ${found.turns} transcript line(s) and ${found.events} event(s), ${found.messages} message(s), ${found.recordings} recording(s), ${found.meetings} meeting(s) they organised. People who share a number cannot be told apart and are erased together.`;
      }),
  },
  async handler(ctx, input) {
    const result = await withData(ctx, input.slug, (data) => data.forget(refOf(input), by(ctx)));
    // Database copies kept from earlier updates still hold the person: they go too (PANT-3318).
    const copies = result.found ? await discardUpdateCopies(ctx) : [];
    return {
      receptionist: input.slug,
      found: result.found,
      adapter: result.adapter,
      erased: result.erased,
      recordings: { deleted: result.recordings.deleted, held_by_provider_not_erased: result.recordings.held },
      held_recording_ids: result.heldRecordingIds,
      notes: [...result.notes, ...copies],
    };
  },
};

/** Deletes the database copies earlier updates kept; returns a note when one has to stay. */
async function discardUpdateCopies(ctx: OperationContext): Promise<string[]> {
  try {
    const { pendingKept } = (await ctx.services.update?.discardBackups(ctx.home)) ?? { pendingKept: false };
    return pendingKept
      ? [
          'An update that has not finished keeps a database copy that still holds this person; it is deleted when the update ends.',
        ]
      : [];
  } catch (error) {
    return [`The database copies kept from earlier updates could not be deleted: ${(error as Error).message}`];
  }
}

// --- memory.export -----------------------------------------------------------------------------

const exportInput = z
  .strictObject({ slug: slugField, to: z.string().min(1, 'pass --to <file> for the new file').max(4096), ...person })
  .refine((input) => named(input as PersonRef) <= 1, {
    message: 'name one person by one of --phone, --email or --contact, or nobody for the whole knowledge',
    path: ['phone'],
  });

const exportOutput = z.strictObject({
  receptionist: z.string(),
  file: z.string(),
  nodes: count,
  /** The phone numbers and email addresses the people are found by. */
  addresses: count,
  edges: count,
  remembered: count,
  notes: z.array(z.string()),
});

const exportText = (input: z.infer<typeof exportInput>): string =>
  `Write ${named(input as PersonRef) === 1 ? `what ${input.slug} holds about one person` : `everything ${input.slug} knows, with the names and numbers of contacts,`} to the file ${input.to}.`;

export const memoryExportOperation: Operation<typeof exportInput, typeof exportOutput> = {
  name: 'memory.export',
  description:
    'Write the knowledge of a receptionist, or of one person, to a new private file as JSON Lines: nodes, keys and edges, then a trailer with the counts.',
  input: exportInput,
  output: exportOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(exportText),
  confirm: {
    // At the terminal the person typed the file themselves; an approval shows them where it would go.
    required: () => false,
    scriptable: true,
    describe: exportText,
  },
  async handler(ctx, input) {
    const one = named(input as PersonRef) === 1;
    const { file, counts, notes } = await withData(ctx, input.slug, (data) =>
      data.exportKnowledge({ to: input.to, surface: surfaceOf(ctx), ...(one ? { person: refOf(input) } : {}) }),
    );
    const { nodes, keys: addresses, edges, remembered } = counts;
    return { receptionist: input.slug, file, nodes, addresses, edges, remembered, notes };
  },
};

// --- retention.run -----------------------------------------------------------------------------

const runInput = z.strictObject({ slug: slugField, dry_run: z.boolean().optional() });

const period = z.number().int().positive().nullable();

const runOutput = z.strictObject({
  receptionist: z.string(),
  dry_run: z.boolean(),
  /** Days each kind is kept; null keeps it. */
  periods: z.strictObject({ transcripts_days: period, contacts_days: period, recordings_days: period }),
  transcripts: z.strictObject({ calls: count, turns: count, events: count }),
  recordings: z.strictObject({ due: count, deleted: count, held_by_provider_not_erased: count }),
  contacts: z.strictObject({ people: count, calls: count, messages: count }),
  /** Meetings that ended longer ago than `meetings.keep_days`. */
  meetings: z.strictObject({ keep_days: z.number().int().positive(), deleted: count }),
  notes: z.array(z.string()),
});

export const retentionRunOperation: Operation<typeof runInput, typeof runOutput> = {
  name: 'retention.run',
  description:
    'Delete what is older than the retention periods of a receptionist now, as the daily sweep does; with dry_run, report what it would delete and change nothing.',
  input: runInput,
  output: runOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, dry_run }) {
    const report = await withData(ctx, slug, (data) => data.retention({ dryRun: dry_run === true }, by(ctx)));
    return {
      receptionist: slug,
      dry_run: report.dryRun,
      periods: report.periods,
      transcripts: report.transcripts,
      recordings: {
        due: report.recordings.due,
        deleted: report.recordings.deleted,
        held_by_provider_not_erased: report.recordings.held,
      },
      contacts: report.contacts,
      meetings: report.meetings,
      notes: report.notes,
    };
  },
};
