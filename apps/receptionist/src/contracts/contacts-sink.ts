// The `contacts_sink` capability contract (D81, D17): where the people a receptionist meets are offered.
// A sink is the operator's own contact book or a file export; Cardea is not one (D8 and D68 keep it
// from building a CRM). With no sink chosen, the built-in `contacts_sink.none` keeps nothing.
//
// One proposal is one person from one conversation. It has two halves that never mix:
//   - `source`, `cardeaContactId` and `trusted` are made by Cardea (ids, times, the contact's level,
//     the handover outcome). `trusted.level_reason` is internal: it goes to the operator's own sink and
//     nowhere else, never to a public receptionist, a prompt or the public listener.
//   - `untrusted` is what the other party said, wrote or showed, or what a model wrote from it (D38).
//     A sink stores and returns it under a marked `untrusted` object and never flattens it into the
//     trusted fields, a note or an instruction.
// Nothing here imports the operations layer, settings or control: the model's side of the application
// may import contracts, and the boundary tests keep these types out of every prompt path.
import { createHmac } from 'node:crypto';
import { z } from 'zod';

export const CONTACTS_SINK_CAPABILITY = 'contacts_sink' as const;

/** The built-in adapter used when none is chosen: it keeps nothing. */
export const CONTACTS_SINK_NONE_ID = 'contacts_sink.none' as const;

/** What the person was met in. `manual` is a contact the operator typed in. */
export const CONTACT_SOURCE_KINDS = ['call', 'meeting', 'chat', 'mail', 'manual'] as const;
export type ContactSourceKind = (typeof CONTACT_SOURCE_KINDS)[number];

export const HANDLE_KINDS = ['linkedin', 'x', 'github', 'site', 'other'] as const;

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, 'an id has letters, digits and . _ : - only');
const text = (max: number) => z.string().trim().min(1).max(max);
const when = z.iso.datetime({ offset: true });

/** Where a proposal came from. All of it is made by Cardea, none of it by the other party. */
export const contactSourceSchema = z.strictObject({
  system: z.literal('cardea'),
  /** Opaque install id (`deriveInstallRef`), never the contact salt. */
  install: id,
  /** The receptionist's short name. */
  receptionist: id,
  kind: z.enum(CONTACT_SOURCE_KINDS),
  /** Opaque call, meeting or message id; with the install, kind and contact it is the idempotency key. */
  ref: id,
  at: when,
  /** An operator-listener address of the conversation; never shown on the public listener. */
  link: z.url().max(2048).optional(),
});
export type ContactSource = z.infer<typeof contactSourceSchema>;

/** What the other party gave, said or wrote, or a model wrote from it. Data only (D38, D41). */
export const untrustedContactSchema = z.strictObject({
  name: text(200).optional(),
  emails: z.array(text(254)).max(10).default([]),
  phones: z.array(text(40)).max(10).default([]),
  handles: z
    .array(z.strictObject({ kind: z.enum(HANDLE_KINDS), value: text(2048) }))
    .max(10)
    .default([]),
  org: text(200).optional(),
  title: text(200).optional(),
  /** Where they were met, as the invite or the person said it. */
  met: z.strictObject({ where: text(500).optional() }).optional(),
  /** One to three lines a model wrote from the conversation: derived from untrusted text. */
  summary: text(2000).optional(),
  /** Who introduced whom, as said in the conversation. */
  intro: z
    .strictObject({ introducedBy: text(200).optional(), to: text(200).optional(), where: text(500).optional() })
    .optional(),
  /**
   * A soft networker's own account of their work (PANT-2996, `ROLODEX_ONLY`): what they do, who they
   * serve and what referrals they give or want. Their words, never Cardea's judgement of the fit.
   */
  networking: z
    .strictObject({
      whatTheyDo: text(500).optional(),
      whoTheyServe: text(500).optional(),
      referralFit: text(500).optional(),
    })
    .optional(),
});
export type UntrustedContact = z.infer<typeof untrustedContactSchema>;

/** What Cardea decided or did. `level_reason` is internal to the operator's own sink. */
export const trustedContactSchema = z.strictObject({
  level: text(64).optional(),
  /** Internal (D68). Never public, never in a prompt, never in a log. */
  level_reason: text(1000).optional(),
  outcome: text(64).optional(),
  followUpAt: when.optional(),
});
export type TrustedContact = z.infer<typeof trustedContactSchema>;

export const contactProposalSchema = z.strictObject({
  source: contactSourceSchema,
  /** The install-scoped contact id (`ct_…`, D58). */
  cardeaContactId: z.string().regex(/^ct_[0-9a-f]{24}$/, 'a contact id looks like ct_ and 24 hex characters'),
  untrusted: untrustedContactSchema,
  trusted: trustedContactSchema.default({}),
});
export type ContactProposal = z.infer<typeof contactProposalSchema>;

/** One conversation with an already proposed person, logged beside the contact. */
export const contactInteractionSchema = z.strictObject({
  source: contactSourceSchema,
  cardeaContactId: contactProposalSchema.shape.cardeaContactId,
  untrusted: z.strictObject({ summary: text(2000).optional() }).default({}),
  trusted: z.strictObject({ outcome: text(64).optional(), followUpAt: when.optional() }).default({}),
});
export type ContactInteraction = z.infer<typeof contactInteractionSchema>;

/**
 * Whose records `forget` removes: those this install's Cardea created for one contact. A sink never
 * removes a record Cardea did not create (another system's, or one the operator made by hand).
 */
export const forgetTargetSchema = z.strictObject({
  install: contactSourceSchema.shape.install,
  cardeaContactId: contactProposalSchema.shape.cardeaContactId,
});
export type ForgetTarget = z.infer<typeof forgetTargetSchema>;

/**
 * `created` and `updated` change the sink's records; `unchanged` is the same proposal arriving again
 * (the idempotency key matched); `not_kept` means this sink keeps nothing (`contacts_sink.none`).
 * `id` is the sink's own id for the record and carries no text from the other party.
 */
export type ProposeResult =
  { status: 'created' | 'updated' | 'unchanged'; id: string } | { status: 'not_kept'; id?: undefined };

export type LogResult = { status: 'logged' | 'unchanged' } | { status: 'not_kept' };

/** How many records `forget` removed, and how many it could not. A failure is reported, never hidden. */
export interface ForgetResult {
  removed: number;
  failed: number;
}

export interface ContactsSink {
  /** Offers one person: creates the record, or updates the one the idempotency key names. */
  propose(proposal: ContactProposal): Promise<ProposeResult>;
  /** Logs one conversation with a person; the same `source.ref` is logged once. */
  log(interaction: ContactInteraction): Promise<LogResult>;
  /** Removes the records this install created for one contact; a second call removes nothing and does not fail. */
  forget(target: ForgetTarget): Promise<ForgetResult>;
  /**
   * What the sink holds, for tests and the doctor: every record exactly as stored, `untrusted` kept
   * apart. An adapter that keeps nothing, or whose records live in another system, leaves it out.
   */
  held?(): readonly ContactProposal[] | Promise<readonly ContactProposal[]>;
  dispose?(): Promise<void>;
}

/** `cardea:<install>:<kind>:<ref>:<contact>`: the same person from the same conversation is one record. */
export function idempotencyKey(source: ContactSource, cardeaContactId: string): string {
  return `cardea:${source.install}:${source.kind}:${source.ref}:${cardeaContactId}`;
}

/**
 * An opaque id for this install that can be sent to a sink: derived from the contact salt, one way,
 * so two installs differ and the salt cannot be recovered from it.
 */
export function deriveInstallRef(salt: string): string {
  return `in_${createHmac('sha256', salt).update('contacts_sink:install', 'utf8').digest('hex').slice(0, 20)}`;
}

/** The text of every untrusted field of a proposal, for a check that none of it was copied elsewhere. */
export function untrustedTexts(untrusted: UntrustedContact): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(visit);
  };
  visit(untrusted);
  return out;
}
