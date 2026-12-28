// The public knowledge shape (D22, D42). A `PublicEntry` is the only thing the
// public-facing path may read from memory: a closed, strict object of five
// plain fields that cannot carry a contact, a provenance or anything private.
// It is exported from the optional `@cardea/conversation/public` entry only.
import { z } from 'zod';

/** The closed schema of one public entry. Any extra field fails the parse. */
export const PublicEntrySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,64}$/),
    kind: z.enum(['faq', 'offer', 'info']),
    title: z.string().max(200),
    body: z.string().max(4000),
    updated_at: z.iso.date(),
  })
  .strict();

/** One piece of public knowledge: an FAQ answer, an offer or a piece of information. */
export type PublicEntry = z.infer<typeof PublicEntrySchema>;

/** The maximum number of entries `PublicKnowledgeReader.search` may return. */
export const PUBLIC_SEARCH_MAX_LIMIT = 5;

/** Read-only access to one scope's public entries. Every method returns `PublicEntry` values and nothing else. */
export interface PublicKnowledgeReader {
  list(): Promise<readonly PublicEntry[]>;
  get(id: string): Promise<PublicEntry | undefined>;
  search?(query: string, opts?: { limit?: number }): Promise<readonly PublicEntry[]>;
}

/** A frozen copy holding exactly the five fields when `value` is a valid entry, otherwise `undefined`. */
export function parsePublicEntry(value: unknown): PublicEntry | undefined {
  const parsed = PublicEntrySchema.safeParse(value);
  return parsed.success ? Object.freeze(parsed.data) : undefined;
}
