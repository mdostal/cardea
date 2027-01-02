// Dispatch and outcomes (PANT-2939, S13.10, D86-D88). A pipeline product (GigRadar first) hands a
// receptionist in an outbound role an approved list of people to message, with the wording the operator
// approved and a context packet; the receptionist works it on its own connection under that
// connection's autonomy mode, and the pipeline reads back what happened as outcomes. Cardea keeps no
// CRM, funnel or campaign logic (D55, D87): a dispatch is one list, an outcome is one fact.
//
// Everything in a dispatch came from outside: names, addresses, the reason, the wording, the context
// packet and every note. It is data to store, show under `untrusted` and put in a draft the operator
// reads, never an instruction to a model (D38). No model sees it in this version: a draft is the
// operator-approved wording with the person's name filled in.
import { z } from 'zod';
import { normaliseProfile } from '../channels/text/linkedin-profile.js';

/** The ways a dispatch reaches a person. `call` uses Plivo (PANT-2950). */
export const DISPATCH_CHANNELS = ['email', 'linkedin', 'call'] as const;
export type DispatchChannel = (typeof DISPATCH_CHANNELS)[number];

/** The connection each channel uses when a dispatch does not name one. */
export const DEFAULT_CONNECTION: Readonly<Record<DispatchChannel, string>> = {
  email: 'channel.gmail',
  linkedin: 'channel.linkedin-paste',
  call: 'channel.phone-plivo',
};

/**
 * What a pipeline can read back. `connected` and `voicemail` are what a call driver records
 * (PANT-2950); `replied`, `flagged_scam` and `sent` happen on their own; `booked`, `opted_out` and
 * `handover_notes` are recorded with `outcomes.add`.
 */
export const OUTCOME_KINDS = [
  'dispatched',
  'sent',
  'replied',
  'connected',
  'voicemail',
  'booked',
  'opted_out',
  'flagged_scam',
  'handover_notes',
  'skipped',
  'cancelled',
] as const;
export type OutcomeKind = (typeof OUTCOME_KINDS)[number];

/** The outcomes a person records by hand, and what each does to the person's place in the dispatch. */
export const RECORDED_OUTCOMES = ['booked', 'opted_out', 'flagged_scam', 'handover_notes'] as const;
export type RecordedOutcome = (typeof RECORDED_OUTCOMES)[number];

export const ITEM_STATES = ['queued', 'drafted', 'sent', 'replied', 'closed', 'skipped', 'cancelled'] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/** States after which nothing more is done for a person. */
export const FINAL_STATES: readonly ItemState[] = ['closed', 'skipped', 'cancelled'];

/**
 * Who submits a dispatch the receptionist made for a person who asked during a call (the one-pager). Its
 * message answers a conversation they opened, so the shared contact check is not asked (PANT-4920).
 */
export const RECEPTIONIST_VIA = 'receptionist';

/** Why a person was not messaged. Fixed words: a pipeline can branch on them. */
export const SKIP_REASONS = [
  'observe_only',
  'audience_operator_only',
  'not_responding',
  'no_connection',
  'marked_other_tool',
  'opted_out',
  'already_active',
  'driver_refused',
  'could_not_prepare',
  'unsupported_channel',
  'dropped',
  /** The shared contact check (PANT-4920) says another tool or person already has them, or they said no. */
  'contact_taken',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** A pipeline's name for itself, and for a list and a person in it: typed ids, never free text. */
export const SOURCE_ID = /^[a-z][a-z0-9_-]{0,31}$/;
export const REF_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const DISPATCH_ID = /^dsp_[0-9a-f]{16}$/;
export const ITEM_ID = /^dit_[0-9a-f]{16}$/;

export const MAX_PEOPLE = 200;
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/\p{Cc}/u.test(value), 'one line of plain text');

const person = z.strictObject({
  ref: z.string().regex(REF_ID, 'the pipeline’s own id for this person: letters, digits and _ . : -'),
  name: oneLine(80).optional(),
  address: z.string().trim().min(3).max(320),
  note: z.string().trim().min(1).max(500).optional(),
});

/** One entry of the context packet: who these people are and why, as the pipeline put it. */
const contextEntry = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'a context key is lower case letters, digits and _'),
  value: z.string().trim().min(1).max(1000),
});

/**
 * The list a pipeline hands over (D87): people, channel, reason, operator-approved wording, context
 * packet. `connection` names the receptionist's own connection to use; without it the channel's
 * default one is used.
 */
/** The address of a person as the channel keeps it: a lower-case email, or a normalised LinkedIn profile. */
export function normaliseAddress(channel: DispatchChannel, address: string): string | undefined {
  if (channel === 'email') {
    const parsed = z.email().safeParse(address.trim().toLowerCase());
    return parsed.success ? parsed.data : undefined;
  }
  if (channel === 'linkedin') return normaliseProfile(address) ?? undefined;
  return /^\+[1-9]\d{6,14}$/.test(address) ? address : undefined;
}

export const dispatchList = z
  .strictObject({
    source: z.string().regex(SOURCE_ID, 'the pipeline product: lower case letters, digits, _ and -'),
    list_ref: z
      .string()
      .regex(REF_ID)
      .optional()
      .describe('the pipeline’s id of this list; resubmitting it changes nothing'),
    channel: z.enum(DISPATCH_CHANNELS),
    connection: z.string().max(96).optional().describe('the receptionist’s own connection, such as channel.gmail:work'),
    reason: oneLine(280).describe('why these people are being contacted'),
    subject: oneLine(200).optional().describe('the subject line, for email'),
    wording: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .describe('the wording the operator approved; {name} becomes the person’s name'),
    follow_up: z
      .strictObject({
        after_days: z.number().int().min(1).max(60),
        wording: z.string().trim().min(1).max(4000),
        max: z.number().int().min(1).max(5).default(1),
      })
      .optional()
      .describe('one more draft after this many days without a reply, up to `max` times'),
    context: z.array(contextEntry).max(16).default([]),
    people: z.array(person).min(1).max(MAX_PEOPLE),
  })
  .superRefine((list, ctx) => {
    if (list.channel === 'call') {
      if (list.follow_up || !list.list_ref || new Set(list.people.map((p) => p.address)).size !== list.people.length)
        ctx.addIssue({ code: 'custom', message: 'Calls require a list_ref, distinct numbers and no follow-up.' });
      for (const p of list.people) {
        const spoken = fillWording(list.wording, p.name);
        if (spoken.length > 1000 || /[\p{Cc}\p{Cf}]|https?:\/\//iu.test(spoken))
          ctx.addIssue({ code: 'custom', message: 'Use up to 1000 characters of plain speech without links.' });
      }
    }
    const seen = new Set<string>();
    for (const [at, p] of list.people.entries()) {
      if (seen.has(p.ref))
        ctx.addIssue({ code: 'custom', path: ['people', at, 'ref'], message: 'a person is listed twice' });
      seen.add(p.ref);
    }
    for (const [at, p] of list.people.entries()) {
      if (normaliseAddress(list.channel, p.address) === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['people', at, 'address'],
          message:
            list.channel === 'call'
              ? 'an E.164 telephone number'
              : list.channel === 'email'
                ? 'an email address'
                : 'a LinkedIn profile address',
        });
      }
    }
    if (list.channel === 'email' && list.subject === undefined) {
      ctx.addIssue({ code: 'custom', path: ['subject'], message: 'an email needs a subject' });
    }
  });
export type DispatchList = z.infer<typeof dispatchList>;

/** `{name}` in operator-approved wording becomes the person's name, cleaned to one short line. */
export function fillWording(wording: string, name: string | undefined): string {
  const clean = (name ?? '')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 80);
  return wording.replaceAll('{name}', () => (clean === '' ? 'there' : clean));
}
