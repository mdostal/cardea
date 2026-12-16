// Screening handover and per-contact knowledge level operations (D27, D54, D55, D58, D68).
// Another product hands a person over for screening (who, thread so far, what they asked for);
// Cardea keeps each contact's knowledge level and why, and hands them back with the outcome.
// Outside text is marked with `untrusted(...)` so API and MCP clients receive it in `untrusted`.
import { z } from 'zod';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { untrusted } from '../../control/untrusted.js';
import {
  type ContactLevelRecord,
  HANDOVER_OUTCOMES,
  HANDOVER_STATUSES,
  type HandoverRecord,
  handOverIn,
  handOverOut,
  listContactLevels,
  normaliseContactKey,
  setContactLevel,
  showHandover,
  THREAD_SPEAKERS,
} from '../../handover/store.js';
import { catalogue, type KnowledgeLevel, levelId } from '../../knowledge/catalogue.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { openSystemStore } from '../../store/system-store.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { emailField, phoneField } from './contacts.js';
import { slugField } from './fields.js';

const sourceField = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i, 'must be a short product name, such as gigradar');

const profileField = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => normaliseProfile(value) !== undefined, 'Expected a LinkedIn profile URL.');

const personNameField = z.string().trim().max(200);
const askedForField = z.string().trim().min(1).max(2000);
const reasonField = z.string().trim().min(1).max(1000);
const handoverIdField = z
  .string()
  .trim()
  .regex(/^ho_[0-9a-f-]{36}$/, 'must be a handover id');

const threadTurnInput = z.strictObject({
  speaker: z.enum(THREAD_SPEAKERS),
  text: z.string().trim().min(1).max(4000),
  at: z.string().trim().max(64).optional(),
});

const threadTurnOutput = () =>
  z.strictObject({
    speaker: z.enum(THREAD_SPEAKERS),
    text: untrusted(z.string(), { source: 'party' }),
    at: z.string().nullable(),
  });

const handoverOutput = () =>
  z.strictObject({
    id: z.string(),
    source: z.string(),
    contact_key: z.string(),
    person_name: untrusted(z.string(), { source: 'party' }),
    person_email: z.string().nullable(),
    person_phone: z.string().nullable(),
    person_profile: z.string().nullable(),
    thread: z.array(threadTurnOutput()),
    asked_for: untrusted(z.string(), { source: 'party' }),
    status: z.enum(HANDOVER_STATUSES),
    outcome: z.enum(HANDOVER_OUTCOMES).nullable(),
    outcome_reason: untrusted(z.string(), { source: 'operator' }).nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  });

const contactLevelOutput = () =>
  z.strictObject({
    contact_key: z.string(),
    person_name: untrusted(z.string(), { source: 'party' }),
    level: z.string(),
    reason: untrusted(z.string(), { source: 'operator' }),
    handover_id: z.string().nullable(),
    handover_source: z.string().nullable(),
    handover_status: z.enum(HANDOVER_STATUSES).nullable(),
    updated_at: z.string(),
  });

function presentHandover(record: HandoverRecord): z.infer<ReturnType<typeof handoverOutput>> {
  return {
    id: record.id,
    source: record.source,
    contact_key: record.contact_key,
    person_name: record.person_name,
    person_email: record.person_email,
    person_phone: record.person_phone,
    person_profile: record.person_profile,
    thread: record.thread.map((turn) => ({
      speaker: turn.speaker,
      text: turn.text,
      at: turn.at ?? null,
    })),
    asked_for: record.asked_for,
    status: record.status,
    outcome: record.outcome,
    outcome_reason: record.outcome_reason,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

function presentContactLevel(record: ContactLevelRecord): z.infer<ReturnType<typeof contactLevelOutput>> {
  return {
    contact_key: record.contact_key,
    person_name: record.person_name,
    level: record.level,
    reason: record.reason,
    handover_id: record.handover_id,
    handover_source: record.handover_source,
    handover_status: record.handover_status,
    updated_at: record.updated_at,
  };
}

async function readInstallLevels(home: Parameters<typeof openSystemStore>[0]): Promise<readonly KnowledgeLevel[]> {
  const sys = await openSystemStore(home);
  try {
    return catalogue((await sys.installSettings()).knowledge_levels);
  } finally {
    await sys.close();
  }
}

function assertKnownLevel(levels: readonly KnowledgeLevel[], id: string): void {
  if (!levels.some((l) => l.id === id)) {
    throw new RefusedOperationError(
      `Unknown knowledge level "${id}". Known levels: ${levels.map((l) => l.id).join(', ')}.`,
    );
  }
}

// --- handover.in -------------------------------------------------------------------------------

const handoverInInput = z
  .strictObject({
    slug: slugField,
    source: sourceField,
    person_name: personNameField.optional(),
    email: emailField.optional(),
    phone: phoneField.optional(),
    profile: profileField.optional(),
    thread: z.array(threadTurnInput).max(50).default([]),
    asked_for: askedForField,
    level: levelId.default('public'),
  })
  .refine((v) => v.email !== undefined || v.phone !== undefined || v.profile !== undefined, {
    message: 'a person needs email, phone, or profile',
    path: ['email'],
  });

const handoverInOutput = z.strictObject({
  handover: handoverOutput(),
  contact_level: contactLevelOutput(),
});

export const handoverInOperation: Operation<typeof handoverInInput, typeof handoverInOutput> = {
  name: 'handover.in',
  description:
    'Hand a person over from another product for screening: who they are, the conversation so far, and what they asked for.',
  input: handoverInInput,
  output: handoverInOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const levels = await readInstallLevels(ctx.home);
    assertKnownLevel(levels, input.level);
    const file = await openReceptionistFile(ctx.home, input.slug);
    try {
      const result = await handOverIn(file.store, {
        source: input.source,
        person: {
          name: input.person_name,
          email: input.email,
          phone: input.phone,
          profile: input.profile,
        },
        thread: input.thread,
        asked_for: input.asked_for,
        initial_level: input.level,
      });
      return {
        handover: presentHandover(result.handover),
        contact_level: presentContactLevel(result.contact_level),
      };
    } finally {
      await file.close();
    }
  },
};

// --- handover.out ------------------------------------------------------------------------------

const handoverOutInput = z.strictObject({
  slug: slugField,
  id: handoverIdField,
  outcome: z.enum(HANDOVER_OUTCOMES),
  reason: reasonField,
  level: levelId.optional(),
});

const handoverOutOutput = z.strictObject({
  handover: handoverOutput(),
  contact_level: contactLevelOutput(),
});

export const handoverOutOperation: Operation<typeof handoverOutInput, typeof handoverOutOutput> = {
  name: 'handover.out',
  description:
    'Hand a screened person back to the calling product with the outcome and, when screening says so, their new knowledge level.',
  input: handoverOutInput,
  output: handoverOutOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    if (input.level !== undefined) {
      const levels = await readInstallLevels(ctx.home);
      assertKnownLevel(levels, input.level);
    }
    const file = await openReceptionistFile(ctx.home, input.slug);
    try {
      const result = await handOverOut(file.store, {
        id: input.id,
        outcome: input.outcome,
        reason: input.reason,
        level: input.level,
      });
      if (result === undefined) {
        throw new RefusedOperationError(`No handover ${input.id} on ${input.slug}.`);
      }
      return {
        handover: presentHandover(result.handover),
        contact_level: presentContactLevel(result.contact_level),
      };
    } finally {
      await file.close();
    }
  },
};

// --- handover.show -----------------------------------------------------------------------------

const handoverShowInput = z.strictObject({
  slug: slugField,
  id: handoverIdField,
});

const handoverShowOutput = z.strictObject({
  handover: handoverOutput(),
  contact_level: contactLevelOutput().nullable(),
});

export const handoverShowOperation: Operation<typeof handoverShowInput, typeof handoverShowOutput> = {
  name: 'handover.show',
  description: 'Show one screening handover with its thread, request, outcome and contact level.',
  input: handoverShowInput,
  output: handoverShowOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    const file = await openReceptionistFile(ctx.home, input.slug);
    try {
      const result = await showHandover(file.store, input.id);
      if (result === undefined) {
        throw new RefusedOperationError(`No handover ${input.id} on ${input.slug}.`);
      }
      return {
        handover: presentHandover(result.handover),
        contact_level: result.contact_level ? presentContactLevel(result.contact_level) : null,
      };
    } finally {
      await file.close();
    }
  },
};

// --- contacts.levels.list ----------------------------------------------------------------------

const contactsLevelsListInput = z.strictObject({
  slug: slugField,
  level: levelId.optional(),
});

const levelSummaryOutput = z.strictObject({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['sayable', 'judgement', 'private']),
  count: z.number().int().nonnegative(),
});

const contactsLevelsListOutput = z.strictObject({
  levels: z.array(levelSummaryOutput),
  contacts: z.array(contactLevelOutput()),
});

export const contactsLevelsListOperation: Operation<typeof contactsLevelsListInput, typeof contactsLevelsListOutput> = {
  name: 'contacts.levels.list',
  description: 'List contacts waiting at each knowledge level, with the reason for each contact.',
  input: contactsLevelsListInput,
  output: contactsLevelsListOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, input) {
    const levels = await readInstallLevels(ctx.home);
    if (input.level !== undefined) assertKnownLevel(levels, input.level);
    const file = await openReceptionistFile(ctx.home, input.slug);
    try {
      const result = await listContactLevels(file.store, levels, { level: input.level });
      return {
        levels: result.levels,
        contacts: result.contacts.map(presentContactLevel),
      };
    } finally {
      await file.close();
    }
  },
};

// --- contacts.levels.set -----------------------------------------------------------------------

const contactsLevelsSetInput = z
  .strictObject({
    slug: slugField,
    person_name: personNameField.optional(),
    email: emailField.optional(),
    phone: phoneField.optional(),
    profile: profileField.optional(),
    level: levelId,
    reason: reasonField,
  })
  .refine((v) => v.email !== undefined || v.phone !== undefined || v.profile !== undefined, {
    message: 'name the contact by email, phone, or profile',
    path: ['email'],
  });

const contactsLevelsSetOutput = z.strictObject({
  contact_level: contactLevelOutput(),
});

export const contactsLevelsSetOperation: Operation<typeof contactsLevelsSetInput, typeof contactsLevelsSetOutput> = {
  name: 'contacts.levels.set',
  description: 'Set a contact knowledge level and the reason for it.',
  input: contactsLevelsSetInput,
  output: contactsLevelsSetOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const levels = await readInstallLevels(ctx.home);
    assertKnownLevel(levels, input.level);
    const contactKey = normaliseContactKey({
      email: input.email,
      phone: input.phone,
      profile: input.profile,
    });
    const file = await openReceptionistFile(ctx.home, input.slug);
    try {
      const record = await setContactLevel(file.store, {
        contact_key: contactKey,
        person_name: input.person_name,
        level: input.level,
        reason: input.reason,
      });
      return { contact_level: presentContactLevel(record) };
    } finally {
      await file.close();
    }
  },
};

export const HANDOVER_OPERATIONS = [
  handoverInOperation,
  handoverOutOperation,
  handoverShowOperation,
  contactsLevelsListOperation,
  contactsLevelsSetOperation,
] as const;
