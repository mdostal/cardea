// `contacts.list` (PANT-3425): the people a receptionist has talked to, newest first, so the operator finds a
// person by name instead of by an id. It reads the calls, messages and booking requests of the receptionist's own
// file and nothing else; the knowledge graph's contacts stay under `contacts.find`. Names, numbers and addresses
// are what callers gave, so they come back as marked data.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { listContactLevels } from '../../handover/store.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';

/** A caller's own words about themselves: a name, a number or an address they gave. */
const given = () => untrusted(z.string(), { source: 'party' });

const listInput = z.strictObject({
  slug: slugField,
  search: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const listOutput = z.strictObject({
  people: z.array(
    z.strictObject({
      contact_id: z.string(),
      /** The names they gave, newest first; empty when they gave none. */
      names: z.array(z.strictObject({ name: given() })),
      phone: given().nullable(),
      email: given().nullable(),
      last_at: z.string(),
      conversations: z.number().int().nonnegative(),
      /** The id of the knowledge level they are at; null when none was set. */
      level: z.string().nullable(),
    }),
  ),
  /** How many people match, over all pages. */
  total: z.number().int().nonnegative(),
});

export const contactsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'contacts.list',
  description:
    'List the people a receptionist has talked to, newest first, with the names they gave, how to reach them, the last time, how many conversations and their level. Search by name, email or number. Requires read_sensitive.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, search, limit, offset }) {
    const records = await ctx.services.callRecords(ctx.home, slug);
    if (records.listPeople === undefined) throw new OperationError('the list of people is not available here.');
    const { people, total } = await records.listPeople({ limit, offset, ...(search === undefined ? {} : { search }) });
    const levels = new Map<string, string>();
    if (people.length > 0) {
      const file = await openReceptionistFile(ctx.home, slug);
      try {
        const listed = await listContactLevels(file.store, []);
        for (const row of listed.contacts) levels.set(row.contact_id, row.level);
      } finally {
        await file.close();
      }
    }
    return {
      people: people.map((person) => ({
        contact_id: person.contactId,
        names: person.names.map((name) => ({ name })),
        phone: person.phone,
        email: person.email,
        last_at: person.lastAt,
        conversations: person.conversations,
        level: levels.get(person.contactId) ?? null,
      })),
      total,
    };
  },
};
