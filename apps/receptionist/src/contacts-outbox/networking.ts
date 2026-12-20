// Rolodex-only filing of a soft networker (PANT-2996, PRD R2.6, `ROLODEX_ONLY`). Triage routes a
// vendor or peer who wants to network or swap referrals to `rolodex_or_deflect` with `networking` set
// (never to the pitch controller). The receptionist asks at most the two questions below, closes with
// the fixed wrap-up line, books nothing, and offers the person to the contacts outbox with this proposal.
//
// What the person said (their name, company, what they do, who they serve, the referrals they give or
// want) goes in the `untrusted` half and stays there (D38). Cardea's own vetting (signals, notes,
// domain age) is never put in the proposal and never in anything the person sees.
import { createHash } from 'node:crypto';
import { type ContactProposal, contactProposalSchema, deriveInstallRef } from '../contracts/contacts-sink.js';

/** The outcome a Rolodex-only filing carries in `trusted.outcome`. */
export const ROLODEX_ONLY_OUTCOME = 'rolodex_only';

/** The one or two questions a networking intake asks, in this order. Fixed text, never a model's. */
export const NETWORKING_INTAKE_QUESTIONS = [
  'What do you do, and who is your ideal client?',
  'What kind of referrals do you give, and which would you like to get?',
] as const;

/** The warm close of a networking intake: no meeting, no slot, no promise of one, no finding. */
export const NETWORKING_WRAP_UP_LINE =
  'Thank you, that is really helpful. I have noted what you do and the referrals you are looking for, and I will make sure it is passed on so we can send the right people your way.';

/** What a networking intake learned, as the person said it. All of it is untrusted. */
export interface NetworkingIntake {
  /** The conversation the person was met in. */
  kind: 'chat' | 'mail' | 'call' | 'meeting';
  /** The session, thread or message id. */
  ref: string;
  contactId: string;
  name?: string | undefined;
  email?: string | undefined;
  org?: string | undefined;
  title?: string | undefined;
  whatTheyDo?: string | undefined;
  whoTheyServe?: string | undefined;
  referralFit?: string | undefined;
}

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const refOf = (ref: string, kind: string): string =>
  ID.test(ref) ? ref : `${kind}-${createHash('sha256').update(ref).digest('hex').slice(0, 24)}`;

const clipped = (value: string | undefined, max: number): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.slice(0, max);
};

/**
 * The proposal that files one networker, or undefined when the intake learned nothing to file: no
 * name, no address and none of the three networking answers.
 */
export function proposalFromNetworking(input: {
  intake: NetworkingIntake;
  salt: string;
  receptionist: string;
  at: string;
}): ContactProposal | undefined {
  const { intake } = input;
  const networking = {
    whatTheyDo: clipped(intake.whatTheyDo, 500),
    whoTheyServe: clipped(intake.whoTheyServe, 500),
    referralFit: clipped(intake.referralFit, 500),
  };
  const answered = Object.values(networking).some((v) => v !== undefined);
  const name = clipped(intake.name, 200);
  const email = clipped(intake.email, 254);
  const org = clipped(intake.org, 200);
  const title = clipped(intake.title, 200);
  if (!answered && name === undefined && email === undefined) return undefined;
  const parsed = contactProposalSchema.safeParse({
    source: {
      system: 'cardea',
      install: deriveInstallRef(input.salt),
      receptionist: input.receptionist,
      kind: intake.kind,
      ref: refOf(intake.ref, intake.kind),
      at: input.at,
    },
    cardeaContactId: intake.contactId,
    untrusted: {
      ...(name === undefined ? {} : { name }),
      emails: email === undefined ? [] : [email],
      ...(org === undefined ? {} : { org }),
      ...(title === undefined ? {} : { title }),
      ...(answered
        ? { networking: Object.fromEntries(Object.entries(networking).filter(([, v]) => v !== undefined)) }
        : {}),
    },
    trusted: { outcome: ROLODEX_ONLY_OUTCOME },
  });
  return parsed.success ? parsed.data : undefined;
}
