// `contacts.import` operation (M5-K): imports people and organizations from a CSV or vCard file
// into the selected memory adapter's knowledge graph through `graph('import')` (always private,
// provenance `external`, relation `imported`). Never changes an existing relation, never creates
// `same_as`, checks all limits before writing, and runs in one transaction.
import { z } from 'zod';
import { CONTACT_IMPORT_MAX_BYTES, type ColumnMap } from '../../knowledge/contact-import/parse.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { withKnowledge } from './knowledge-access.js';

const MAP_KEYS = new Set(['name', 'email', 'phone', 'org']);

function parseMapString(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      throw new Error(`--map entry "${trimmed}" must be key=column (keys: name, email, phone, org)`);
    }
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim();
    if (!MAP_KEYS.has(key)) {
      throw new Error(`--map key "${key}" is not supported (use name, email, phone or org)`);
    }
    if (val.length === 0) {
      throw new Error(`--map key "${key}" needs a column name`);
    }
    out[key] = val;
  }
  return out;
}

const mapSchema = z.preprocess(
  (value) => (typeof value === 'string' ? parseMapString(value) : value),
  z
    .strictObject({
      name: z.string().trim().min(1).max(100).optional(),
      email: z.string().trim().min(1).max(100).optional(),
      phone: z.string().trim().min(1).max(100).optional(),
      org: z.string().trim().min(1).max(100).optional(),
    })
    .optional(),
);

const fileField = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^/\\\0]+$/, 'must be a file name, not a path'),
  text: z.string().refine((text) => Buffer.byteLength(text, 'utf8') <= CONTACT_IMPORT_MAX_BYTES, {
    message: `file exceeds the 10 MB size limit (${CONTACT_IMPORT_MAX_BYTES} bytes)`,
  }),
});

const importInput = z.strictObject({
  slug: slugField,
  file: fileField,
  format: z.enum(['csv', 'vcard']).optional(),
  map: mapSchema,
  dry_run: z.boolean().default(false),
});

const bucketOutput = z.strictObject({
  count: z.number().int().nonnegative(),
  rows: z.array(z.number().int().positive()),
});

const skippedOutput = z.strictObject({
  count: z.number().int().nonnegative(),
  rows: z.array(z.number().int().positive()),
  reasons: z.record(z.string(), z.number().int().nonnegative()),
});

const importOutput = z.strictObject({
  file: z.string(),
  format: z.enum(['csv', 'vcard']),
  dry_run: z.boolean(),
  added: bucketOutput,
  updated: bucketOutput,
  skipped: skippedOutput,
  conflicts: bucketOutput,
  dropped_values: bucketOutput,
});

export const contactsImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'contacts.import',
  description:
    'Import people and organizations from a CSV or vCard file into the receptionist knowledge graph; imported contacts are always private, external and carry no privilege.',
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: (input) => !input.dry_run,
    describe: (input) =>
      `Import contacts from ${input.file.name} into ${input.slug} (all imported contacts are private, external, and carry no screening privilege).`,
    scriptable: true,
  },
  async handler(ctx, input) {
    return withKnowledge(ctx, input.slug, async (knowledge) => {
      const report = await knowledge.importContacts({
        fileName: input.file.name,
        text: input.file.text,
        format: input.format,
        map: input.map as ColumnMap | undefined,
        dryRun: input.dry_run,
      });
      return {
        file: report.file,
        format: report.format,
        dry_run: report.dry_run,
        added: { count: report.added.count, rows: [...report.added.rows] },
        updated: { count: report.updated.count, rows: [...report.updated.rows] },
        skipped: {
          count: report.skipped.count,
          rows: [...report.skipped.rows],
          reasons: { ...report.skipped.reasons },
        },
        conflicts: { count: report.conflicts.count, rows: [...report.conflicts.rows] },
        dropped_values: { count: report.dropped_values.count, rows: [...report.dropped_values.rows] },
      };
    });
  },
};
