// Operator commands to load and inspect per-caller account records (M5-T, plan 4.8, 4.11, 4.12):
// `memory.account.set`, `memory.account.show`, and `memory.account.import`.
import { z } from 'zod';
import { accountKeySchema, accountKeysSchema } from '../../answers/account-rules.js';
import { listFrom } from '../../answers/rules.js';
import { untrusted } from '../../control/untrusted.js';
import { CONTACT_IMPORT_MAX_BYTES } from '../../knowledge/contact-import/parse.js';
import { KnowledgeRefusal } from '../../knowledge/service.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

async function withAccountMemory<T>(
  ctx: OperationContext,
  slug: Slug,
  fn: (access: Awaited<ReturnType<NonNullable<OperationContext['services']['accountMemory']>>>) => Promise<T>,
): Promise<T> {
  if (ctx.services.accountMemory === undefined) {
    throw new OperationError('account memory is not available in this process.');
  }
  const access = await ctx.services.accountMemory(ctx.home, slug);
  try {
    return await fn(access);
  } catch (error) {
    if (error instanceof KnowledgeRefusal) throw new OperationError(error.message);
    throw error;
  } finally {
    await access.close();
  }
}

const phoneField = z.string().trim().min(3, 'a phone number is required').max(64);

const setInput = z.strictObject({
  slug: slugField,
  phone: phoneField,
  key: accountKeySchema,
  value: z.string().min(1, 'a value is required').max(4000),
});

const setOutput = z.strictObject({
  receptionist: z.string(),
  contact_id: z.string(),
  key: z.string(),
});

const setText = (input: z.infer<typeof setInput>): string =>
  `Store "${input.key}" for one caller, so ${input.slug} can use it.`;

export const memoryAccountSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'memory.account.set',
  description:
    'Set one per-caller account record keyed by phone number (resolved via contactIdFor) in the receptionist memory adapter. Approval-required over the API and MCP.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: () => true,
  approvalRequiredWhenLabel: 'writes a per-caller account record',
  approvalSummary: byName(setText),
  confirm: {
    required: () => true,
    describe: setText,
    scriptable: false,
  },
  async handler(ctx, input) {
    const result = await withAccountMemory(ctx, input.slug, (access) =>
      access.set({ phone: input.phone, key: input.key, value: input.value }),
    );
    return { receptionist: input.slug, contact_id: result.contactId, key: result.key };
  },
};

const showInput = z.strictObject({
  slug: slugField,
  phone: phoneField,
  keys: z.preprocess(listFrom(','), accountKeysSchema.optional()),
});

const showOutput = z.strictObject({
  receptionist: z.string(),
  contact_id: z.string(),
  records: z.array(
    z.strictObject({
      key: z.string(),
      value: untrusted(z.string(), { source: 'operator' }),
    }),
  ),
});

export const memoryAccountShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'memory.account.show',
  description:
    'Show stored account records for a phone number (resolved via contactIdFor). Values are returned in the untrusted field.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    const result = await withAccountMemory(ctx, input.slug, (access) =>
      access.show({ phone: input.phone, ...(input.keys === undefined ? {} : { keys: input.keys }) }),
    );
    return {
      receptionist: input.slug,
      contact_id: result.contactId,
      records: result.records.map((r) => ({ key: r.key, value: r.value })),
    };
  },
};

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
  dry_run: z.boolean(),
  written: bucketOutput,
  skipped: skippedOutput,
});

const importText = (input: z.infer<typeof importInput>): string =>
  `Bring in the caller records of the file ${input.file.name}, so ${input.slug} can use them.`;

export const memoryAccountImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'memory.account.import',
  description:
    'Import per-caller account records from a CSV file (columns: phone, key, value) into the receptionist memory adapter. Approval-required over the API and MCP.',
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalRequiredWhen: (input) => !input.dry_run,
  approvalRequiredWhenLabel: 'dry_run is false (writes account records)',
  approvalSummary: byName(importText),
  confirm: {
    required: (input) => !input.dry_run,
    describe: importText,
    scriptable: false,
  },
  async handler(ctx, input) {
    const report = await withAccountMemory(ctx, input.slug, (access) =>
      access.importCsv({ fileName: input.file.name, text: input.file.text, dryRun: input.dry_run }),
    );
    return {
      file: report.file,
      dry_run: report.dry_run,
      written: { count: report.written.count, rows: [...report.written.rows] },
      skipped: { count: report.skipped.count, rows: [...report.skipped.rows], reasons: { ...report.skipped.reasons } },
    };
  },
};

export const MEMORY_ACCOUNT_OPERATIONS = [
  memoryAccountSetOperation,
  memoryAccountShowOperation,
  memoryAccountImportOperation,
] as const;
