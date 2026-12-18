// The calendar policy's part in one conversation (S13.5, PANT-2938): the recipient's tier, decided once
// as the session starts, the leak guard around every reply, and, on a typed channel only, the one booking
// page the recipient may be given. On a call no page is put in front of the model at all: links are
// never read aloud (PANT-2727), and a one-use link goes out through the booking flow instead.
import { type ContentPart, type OutputGuard, systemNotice } from '@cardea/conversation';
import type { TierDecision } from './identity.js';
import {
  bookingLinkFor,
  guardOutbound,
  type OutboundSurface,
  type PolicyRefusal,
  wrapLeakGuard,
} from './leak-guard.js';
import type { BookingTier, CalendarPolicy } from './schema.js';

export interface SessionPolicy {
  /** The policy itself, for the times offered (S13.6). Never put into a prompt. */
  readonly policy: CalendarPolicy;
  readonly tier: BookingTier;
  readonly verified: boolean;
  /** Wraps the session's output guard with the leak guard. */
  wrapGuard(base: OutputGuard): OutputGuard;
  /** What the model is told of the policy: at most the one page this recipient may be given. */
  contextParts(): readonly ContentPart[];
  /** Guards a text that leaves the session some other way (a booking link, a tool output). */
  guardText(text: string, surface: OutboundSurface): string;
}

export interface SessionPolicyOptions {
  policy: CalendarPolicy;
  decision: TierDecision;
  /** True on a typed channel, where a page may be written into a reply or a draft. */
  offerPage: boolean;
  onRefused(refusal: PolicyRefusal): void;
}

export function createSessionPolicy(opts: SessionPolicyOptions): SessionPolicy {
  const { policy, decision } = opts;
  const page = bookingLinkFor(policy, decision.tier);
  return Object.freeze({
    policy,
    tier: decision.tier,
    verified: decision.verified,
    wrapGuard: (base: OutputGuard) =>
      wrapLeakGuard(base, { policy, tier: decision.tier, onRefused: (refusal) => opts.onRefused(refusal) }),
    contextParts: () =>
      opts.offerPage && page !== undefined
        ? [
            systemNotice(
              `If the other party asks for a booking page, the only one you may give them is ${page}. Never write any other booking page or calendar address.`,
            ),
          ]
        : [],
    guardText(text: string, surface: OutboundSurface) {
      const guarded = guardOutbound(policy, text, { tier: decision.tier, surface });
      for (const refusal of guarded.refusals) opts.onRefused(refusal);
      return guarded.text;
    },
  });
}
