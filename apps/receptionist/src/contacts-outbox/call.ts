// The proposal a finished call makes (PANT-2881, D81): the person who called, as far as the call
// learned who they are. Cardea made the ids, the time and the outcome; what the
// caller said (a name, a number to call back, the model's summary of the call) goes in the `untrusted`
// half and stays there (D38). A call that learned no name and no number offers nobody: a proposal with
// nothing to say about a person is not worth the operator's attention.
import { createHash } from 'node:crypto';
import { type ContactProposal, contactProposalSchema, deriveInstallRef } from '../contracts/contacts-sink.js';
import type { CallOutcome } from '../contracts/index.js';
import { normaliseValidPhone } from '../knowledge/contact-import/parse.js';

/** What the call sink was told when a call ended; the message and the summary are untrusted. */
export interface FinishedCall {
  sessionId: string;
  contactId: string;
  outcome: CallOutcome;
  /** `email` is the address a seller or partner gave for the one-pager (PANT-3530). */
  message?: { callerName?: string; callbackNumber?: string; email?: string } | undefined;
  summary?: string | undefined;
}

/** An email address the caller gave, lower-cased, or undefined when it is not one. */
function callerEmail(value: string): string | undefined {
  const address = value.trim().toLowerCase();
  return address.length <= 254 && /^[^\s@\p{Cc}]{1,64}@[^\s@\p{Cc}]{1,190}\.[^\s@\p{Cc}]{2,63}$/u.test(address)
    ? address
    : undefined;
}

const ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** An id the contract accepts for a conversation: the session id itself, or a hash of it when it has odd characters. */
export const refOf = (sessionId: string): string =>
  ID.test(sessionId) ? sessionId : `call-${createHash('sha256').update(sessionId).digest('hex').slice(0, 24)}`;

/** The proposal for one finished call, or undefined when the call learned nobody to offer. */
export function proposalFromCall(input: {
  call: FinishedCall;
  salt: string;
  receptionist: string;
  at: string;
}): ContactProposal | undefined {
  const { call } = input;
  const name = call.message?.callerName?.trim();
  const phone = call.message?.callbackNumber === undefined ? null : normaliseValidPhone(call.message.callbackNumber);
  const email = call.message?.email === undefined ? undefined : callerEmail(call.message.email);
  if ((name === undefined || name === '') && phone === null && email === undefined) return undefined;
  const parsed = contactProposalSchema.safeParse({
    source: {
      system: 'cardea',
      install: deriveInstallRef(input.salt),
      receptionist: input.receptionist,
      kind: 'call',
      ref: refOf(call.sessionId),
      at: input.at,
    },
    cardeaContactId: call.contactId,
    untrusted: {
      ...(name === undefined || name === '' ? {} : { name: name.slice(0, 200) }),
      ...(email === undefined ? {} : { emails: [email] }),
      phones: phone === null ? [] : [phone],
      ...(call.summary === undefined || call.summary.trim() === ''
        ? {}
        : { summary: call.summary.trim().slice(0, 2000) }),
    },
    trusted: { outcome: call.outcome.kind },
  });
  return parsed.success ? parsed.data : undefined;
}
