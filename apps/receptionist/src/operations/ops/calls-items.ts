// The action items of call notes as rows (PANT-3658, s29-meeting-notes). `calls.items` lists them, of
// one call or of every call, open ones first by the day they are due; `calls.items.tick` sets or clears
// one item's done mark (or clears it with `undo`). Item text, owner name, the words used, who said them and the words that named
// the day are model-written from caller words, so they come back only under `untrusted` and listing
// needs `read_sensitive`. A tick is an ordinary write (design section 8, C2): it changes no rule, sends
// nothing and reads back no caller text, so it needs `write` only.
import { z } from 'zod';
import type { ActionItem } from '../../calls/action-items.js';
import { ACTION_KINDS, ACTION_OWNERS } from '../../calls/notes.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation } from '../types.js';
import { receptionistOf } from './calls-judge.js';
import { slugField } from './fields.js';
import { recordIdField, summaryText } from './records.js';

/** The item's place in the notes, 0 first, as `calls.actions.send` numbers them; typed digits at the CLI. */
const digits = (value: unknown) => (typeof value === 'string' && /^\d{1,3}$/u.test(value) ? Number(value) : value);
const indexField = z.preprocess(digits, z.number().int().min(0).max(119));

/** One action item as the operations return it; `calls.notes` returns the same fields. */
export const itemFields = {
  index: z.number().int(),
  owner: z.enum(ACTION_OWNERS),
  owner_name: summaryText().nullable(),
  text: summaryText(),
  kind: z.enum(ACTION_KINDS),
  words: summaryText().nullable(),
  said_by: summaryText().nullable(),
  from: z.enum(['cardea', 'circleback']),
  /** The day it is due, YYYY-MM-DD, only when one was named on the call; never made up. */
  due: z.string().nullable(),
  /** The words that named the day. */
  due_words: summaryText().nullable(),
  done: z.boolean(),
  done_at: z.string().nullable(),
};

export const itemOf = (item: ActionItem) => ({
  index: item.index,
  owner: item.owner,
  owner_name: item.ownerName,
  text: item.text,
  kind: item.kind,
  words: item.words,
  said_by: item.saidBy,
  from: item.from,
  due: item.due,
  due_words: item.dueWords,
  done: item.doneAt !== null,
  done_at: item.doneAt,
});

const listInput = z.strictObject({
  slug: slugField.optional(),
  /** One call's items; every call's when left out. */
  id: recordIdField.optional().describe("one call's items; every call's when left out"),
  /** Done items too; open ones only when left out. */
  done: z.boolean().default(false).describe('include items already done'),
  limit: z.number().int().min(1).max(500).default(100),
});
const listOutput = z.strictObject({
  items: z.array(z.strictObject({ call_id: z.string(), ...itemFields })),
});

export const callsItemsOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'calls.items',
  description:
    "List the action items of call and meeting notes: one call's, or every call's with open ones first by the day they are due. Each has its owner, the day it is due when one was named, and whether it is done. Item text and the words used come back under untrusted. Requires read_sensitive.",
  input: listInput,
  output: listOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug: named, id, done, limit }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.items needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const records = await ctx.services.callRecords(ctx.home, slug);
    if (!records.actionItems || !records.allActionItems) throw new OperationError('Action items are not available.');
    let items: ActionItem[];
    if (id === undefined) items = await records.allActionItems({ done, limit });
    else {
      if (!(await records.getCall(id))) throw new OperationError('No such call for this receptionist.');
      items = (await records.actionItems(id)).filter((item) => done || item.doneAt === null).slice(0, limit);
    }
    return { items: items.map((item) => ({ call_id: item.callId, ...itemOf(item) })) };
  },
};

const tickInput = z.strictObject({
  slug: slugField.optional(),
  id: recordIdField,
  index: indexField.describe('the item by its place in the notes, 0 first'),
  /** Clears the done mark instead of setting it. */
  undo: z.boolean().default(false).describe('mark it not done again'),
});
const tickOutput = z.strictObject({
  call_id: z.string(),
  index: z.number().int(),
  done: z.boolean(),
  done_at: z.string().nullable(),
  changed: z.boolean(),
});

export const callsItemsTickOperation: Operation<typeof tickInput, typeof tickOutput> = {
  name: 'calls.items.tick',
  description:
    'Mark one action item of a call done, or not done again with undo. The item is named by its place in the notes, 0 first, as calls.items lists it. Asking again changes nothing.',
  input: tickInput,
  output: tickOutput,
  slugArg: 'slug',
  scopes: ['write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  async handler(ctx, { slug: named, id, index, undo }) {
    const slug = await receptionistOf(ctx, named);
    const records = await ctx.services.callRecords(ctx.home, slug);
    if (!records.tickActionItem) throw new OperationError('Action items are not available.');
    const result = await records.tickActionItem(id, index, !undo, new Date().toISOString());
    if (result === undefined) {
      if (!(await records.getCall(id))) throw new OperationError('No such call for this receptionist.');
      throw new OperationError(`This call has no action item ${index}; run cardea calls items --id ${id}.`);
    }
    return { call_id: id, index, done: result.doneAt !== null, done_at: result.doneAt, changed: result.changed };
  },
};
