// Google's consent, started by a signed-in person approving "Connect Gmail" (D110, PANT-3413) or a Google calendar
// for reading or booking (PANT-3414) in the browser.
//
// The terminal wizard listens on a loopback port of its own for Google's answer (adapters/calendar/google/grant.ts).
// The browser cannot use that: the person's browser comes back to the operator listener instead, at
// GOOGLE_RETURN_ROUTE. That route has no bearer token (a top-level page load from Google carries none), so what
// speaks for the person is the `state` this module made: 256 random bits, only ever handed to the signed-in
// session that approved, used once, gone after ten minutes. The PKCE verifier and the client secret stay here and
// never leave this process; the code that comes back is worth nothing without them.
import type { Secret } from '@cardea/conversation';
import { consentAddress, consentSecrets, sameState } from '../../adapters/calendar/google/grant.js';

/** Where Google sends the person's browser back to, on the operator listener. */
export const GOOGLE_RETURN_ROUTE = '/api/v1/ui/google/return';

/** As long as the terminal's own listener waits: time to read the consent page, not to leave it open for days. */
export const CONSENT_WAIT_MS = 10 * 60_000;

/** A few people approving at once is plenty; a flood of starts cannot grow the map without end. */
const MOST_AT_ONCE = 16;

/** What the grant is for: a Gmail connection, the read calendar, or the booking calendar. */
export type ConsentKind = 'gmail' | 'calendar' | 'booking';

export interface StartedConsent {
  kind: ConsentKind;
  approvalId: string;
  /** The browser session that approved: the grant is applied with it as the approver. */
  callerId: string;
  clientId: string;
  clientSecret: Secret;
  /** What else the person typed while approving, applied with the grant. */
  typed: ReadonlyMap<string, Secret>;
  redirectUri: string;
  /** The Host the answer must come back on: the one the person approved from. */
  host: string;
  scopes: readonly string[];
  /** True when Google must give exactly `scopes`, nothing more. */
  exact: boolean;
  /** Booking with no calendar named: once Google said yes, Cardea makes this receptionist's own calendar. */
  makeCalendarFor?: string;
}

interface Waiting extends StartedConsent {
  state: string;
  verifier: string;
  until: number;
}

export interface Consents {
  /** Starts one consent and returns Google's page for it. A new start for the same approval replaces the old. */
  start(consent: StartedConsent): string;
  /**
   * The consent `state` belongs to, taken out so it cannot be used twice; `undefined` when it is unknown, ran out
   * of time, or `host` is not the one it was started from.
   */
  take(state: string, host: string | undefined): (StartedConsent & { verifier: string }) | undefined;
  /** True while a consent for `approvalId` is waiting for Google's answer. */
  waiting(approvalId: string): boolean;
  clear(): void;
}

export function createConsents(now: () => number = () => Date.now()): Consents {
  const pending: Waiting[] = [];
  const drop = (index: number) => pending.splice(index, 1)[0];
  const sweep = () => {
    for (let i = pending.length - 1; i >= 0; i--) if ((pending[i]?.until ?? 0) <= now()) drop(i);
  };
  return {
    start(consent) {
      sweep();
      const before = pending.findIndex((one) => one.approvalId === consent.approvalId);
      if (before >= 0) drop(before);
      if (pending.length >= MOST_AT_ONCE) drop(0);
      const { state, verifier, challenge } = consentSecrets();
      pending.push({ ...consent, state, verifier, until: now() + CONSENT_WAIT_MS });
      return consentAddress({
        clientId: consent.clientId,
        redirectUri: consent.redirectUri,
        scopes: consent.scopes,
        challenge,
        state,
      });
    },
    take(state, host) {
      sweep();
      const index = pending.findIndex((one) => sameState(state, one.state));
      if (index < 0) return undefined;
      // Taken even when the Host is wrong: an answer that came back the wrong way ends this attempt.
      const found = drop(index);
      if (found === undefined || host === undefined || host !== found.host) return undefined;
      const { state: _state, until: _until, ...consent } = found;
      return consent;
    },
    waiting(approvalId) {
      sweep();
      return pending.some((one) => one.approvalId === approvalId);
    },
    clear() {
      pending.length = 0;
    },
  };
}

/** True when Google accepts `host` as a loopback redirect without the person registering it. */
export function isLoopbackRedirect(host: string): boolean {
  return /^127\.0\.0\.1:\d{1,5}$/.test(host) || /^\[::1\]:\d{1,5}$/.test(host);
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** The plain page the person sees when Google sends them back: no script, nothing loaded, the way back to Cardea. */
export function returnPage(lines: readonly string[]): string {
  const body = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cardea</title></head><body>${body}<p><a href="/ui/">Back to Cardea</a></p></body></html>`;
}

export const RETURN_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
} as const;
