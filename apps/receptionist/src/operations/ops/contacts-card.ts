// `contacts.card.show`, `contacts.card.set`, `contacts.card.remove` (M6-07, D53):
// The operator sees a caller's card and the conversations each line comes from, corrects a line,
// adds one or removes one. Correcting is not approval-required (D41): it changes what is known,
// not what the receptionist may do. Text on a card is marked `untrusted`.
import { z } from 'zod';
import { CARD_KINDS, CARD_PROVENANCES, type CardLine } from '../../calls/card.js';
import { untrusted } from '../../control/untrusted.js';
import { type CardContactRef, type CallerCardsAccess, CallerCardsError } from '../../core/caller-cards.js';
import type { Slug } from '../../store/slug.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { emailField, phoneField } from './contacts.js';
import { slugField } from './fields.js';

const contactIdField = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/, 'must be a contact id, as cardea calls show prints it');

const isoDayField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');

const contactFields = {
  phone: phoneField.optional(),
  email: emailField.optional(),
  contact: contactIdField.optional(),
};

const countNamed = (input: CardContactRef): number =>
  [input.phone, input.email, input.contact].filter((value) => value !== undefined).length;

const refOf = (input: { [K in keyof CardContactRef]: CardContactRef[K] | undefined }): CardContactRef => ({
  ...(input.phone !== undefined ? { phone: input.phone } : {}),
  ...(input.email !== undefined ? { email: input.email } : {}),
  ...(input.contact !== undefined ? { contact: input.contact } : {}),
});

async function withCards<T>(
  ctx: OperationContext,
  slug: Slug,
  fn: (cards: CallerCardsAccess) => Promise<T>,
): Promise<T> {
  if (ctx.services.callerCards === undefined) {
    throw new OperationError('the cards of callers are not available in this process.');
  }
  try {
    const cards = await ctx.services.callerCards(ctx.home, slug);
    try {
      return await fn(cards);
    } finally {
      await cards.close();
    }
  } catch (error) {
    if (error instanceof CallerCardsError) throw new RefusedOperationError(error.message);
    throw error;
  }
}

const earlierOutput = () =>
  z.strictObject({
    value: untrusted(z.string(), { source: 'summary' }),
    at: z.string(),
    call: z.string(),
  });

const cardLineOutput = () =>
  z.strictObject({
    id: z.number().int().positive(),
    kind: z.enum(CARD_KINDS),
    name: untrusted(z.string(), { source: 'summary' }),
    value: untrusted(z.string(), { source: 'summary' }),
    by: untrusted(z.string(), { source: 'summary' }),
    provenance: z.enum(CARD_PROVENANCES),
    at: z.string(),
    calls: z.array(z.string()),
    on: z.string().nullable(),
    done: z.string().nullable(),
    before: z.array(earlierOutput()),
  });

const conversationOutput = () =>
  z.strictObject({
    id: z.string(),
    started_at: z.string(),
    ended_at: z.string(),
    summary: untrusted(z.string(), { source: 'summary' }).nullable(),
  });

const presentLine = (line: CardLine): z.infer<ReturnType<typeof cardLineOutput>> => ({
  id: line.id,
  kind: line.kind,
  name: line.name,
  value: line.value,
  by: line.by,
  provenance: line.provenance ?? 'model',
  at: line.at,
  calls: [...line.calls],
  on: line.on ?? null,
  done: line.done ?? null,
  before: (line.before ?? []).map((entry) => ({ value: entry.value, at: entry.at, call: entry.call })),
});

// --- contacts.card.show ------------------------------------------------------------------------

const showInput = z
  .strictObject({ slug: slugField, ...contactFields })
  .refine((input) => countNamed(input) === 1, {
    message: 'name the contact by exactly one of --phone, --email or --contact',
    path: ['phone'],
  });

const showOutput = z.strictObject({
  receptionist: z.string(),
  contact_id: z.string(),
  lines: z.array(cardLineOutput()),
  conversations: z.array(conversationOutput()),
});

export const contactsCardShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'contacts.card.show',
  description:
    'Show the caller card of one contact, with the source call ids for each line and their recent vouched-for conversations. Card text is returned in untrusted.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  handler: (ctx, input) =>
    withCards(ctx, input.slug, async (cards) => {
      const view = await cards.show(refOf(input));
      return {
        receptionist: input.slug,
        contact_id: view.contactId,
        lines: view.lines.map(presentLine),
        conversations: view.conversations.map((c) => ({
          id: c.id,
          started_at: c.started_at,
          ended_at: c.ended_at,
          summary: c.summary,
        })),
      };
    }),
};

// --- contacts.card.set -------------------------------------------------------------------------

const setInput = z
  .strictObject({
    slug: slugField,
    ...contactFields,
    line: z.coerce.number().int().positive().optional(),
    kind: z.enum(CARD_KINDS).optional(),
    name: z.string().trim().min(1).max(60).optional(),
    value: z.string().trim().min(1).max(200),
    on: isoDayField.optional(),
    done: z.string().trim().min(1).max(40).optional(),
  })
  .refine((input) => countNamed(input) === 1, {
    message: 'name the contact by exactly one of --phone, --email or --contact',
    path: ['phone'],
  })
  .refine((input) => input.line !== undefined || (input.kind !== undefined && input.name !== undefined), {
    message: 'adding a new line needs --kind and --name (or pass --line <id> to correct an existing line)',
    path: ['kind'],
  });

const setOutput = z.strictObject({
  receptionist: z.string(),
  contact_id: z.string(),
  line: cardLineOutput(),
  created: z.boolean(),
});

export const contactsCardSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'contacts.card.set',
  description:
    'Add a new operator line to a caller card, or correct an existing line by id. Operator lines have provenance "operator" and are never changed or dropped by the model.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, input) =>
    withCards(ctx, input.slug, async (cards) => {
      const result = await cards.set(refOf(input), {
        line: input.line,
        kind: input.kind,
        name: input.name,
        value: input.value,
        on: input.on,
        done: input.done,
      });
      return {
        receptionist: input.slug,
        contact_id: result.contactId,
        line: presentLine(result.line),
        created: result.created,
      };
    }),
};

// --- contacts.card.remove ----------------------------------------------------------------------

const removeInput = z
  .strictObject({
    slug: slugField,
    ...contactFields,
    line: z.coerce.number().int().positive(),
  })
  .refine((input) => countNamed(input) === 1, {
    message: 'name the contact by exactly one of --phone, --email or --contact',
    path: ['phone'],
  });

const removeOutput = z.strictObject({
  receptionist: z.string(),
  contact_id: z.string(),
  line: z.number().int().positive(),
  removed: z.boolean(),
});

export const contactsCardRemoveOperation: Operation<typeof removeInput, typeof removeOutput> = {
  name: 'contacts.card.remove',
  description: 'Remove one line from a caller card by its line id.',
  input: removeInput,
  output: removeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  handler: (ctx, input) =>
    withCards(ctx, input.slug, async (cards) => {
      const result = await cards.remove(refOf(input), input.line);
      return {
        receptionist: input.slug,
        contact_id: result.contactId,
        line: input.line,
        removed: result.removed,
      };
    }),
};

export const CONTACTS_CARD_OPERATIONS = [
  contactsCardShowOperation,
  contactsCardSetOperation,
  contactsCardRemoveOperation,
] as const;
