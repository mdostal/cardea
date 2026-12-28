// The lookup step of the call screen (s24-research, proposed D125 (5)): one company host heard in the meeting, looked
// up through the receptionist's `lookup` capability on the operator's press, or for every candidate host when
// `screen.lookup.auto` is on. Only the host leaves the install, never call text, a name or a word of the meeting.
//
// Code holds the rules, never a model: a host that is not a registrable public domain, an IP address or a free mail
// domain is refused before any request (the brief's rule, `companyHost`); the listening gate must be open; the room's
// spend allows at most 10 lookups per call (`SCREEN_STEP_RUNS.lookup`). A lookup costs no model spend.
//
// What comes back is the page's own description: text of the origin `party`, quoted on the operator's stream as
// `screen.lookup`, registered with the call's wall before it is published (D120), and handed to no model (S24.53).
import { companyHost } from '../booking/brief.js';
import type { Lookup, LookupResult } from '../contracts/lookup.js';
import type { ConversationEventBus } from '../events/bus.js';
import { type ScreenLookupReason, type ScreenLookupState, type UntrustedText, untrustedText } from '../events/types.js';
import type { CallWall } from '../meetings/companion/wall.js';
import type { ScreenGate } from './gate.js';
import type { ScreenSpend } from './spend.js';

/** One lookup as the screen keeps it: the latest state, the host and, once found, the description and its page. */
export interface ScreenLookup {
  id: string;
  state: ScreenLookupState;
  reason?: ScreenLookupReason;
  candidateId?: string;
  host?: UntrustedText;
  description?: UntrustedText;
  /** When it was asked, or for `found` when the page was read. */
  at: string;
}

/** A lookup costs no model spend: it counts against the step's cap of runs only. */
const NO_USAGE = { inputTokens: 0, outputTokens: 0 } as const;

/**
 * The host in a name or address heard in the call, lower case: `https://www.acme.example/about` gives
 * `www.acme.example`. Undefined for anything that is not a public company domain ("Acme", an IP address, a free
 * mail domain), so no request is made for it.
 */
export function lookupHost(text: string): string | undefined {
  const bare = text
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  return companyHost(bare);
}

export interface LookupStepDeps {
  bus: Pick<ConversationEventBus, 'publishScreen'>;
  gate: Pick<ScreenGate, 'may' | 'listening'>;
  wall: Pick<CallWall, 'register'>;
  spend: Pick<ScreenSpend, 'may' | 'charge'>;
  /** The receptionist's lookup adapter. */
  lookup: Lookup;
  now?: () => Date;
}

export interface LookupRequest {
  slug: string;
  meetingId: string;
  lookupId: string;
  /** What was heard or typed: a host or a web address. */
  text: string;
  candidateId?: string;
}

/**
 * Runs one lookup and publishes it: `pending` at once, then `found`, `nothing`, `refused` or `failed`. Returns the
 * last state. A publish that fails changes nothing: the lookup still counts against the cap.
 */
export async function runLookup(deps: LookupStepDeps, request: LookupRequest): Promise<ScreenLookup> {
  const now = deps.now ?? (() => new Date());
  const { slug, meetingId, lookupId } = request;
  const host = lookupHost(request.text);
  const shown = host ?? request.text.trim().slice(0, 253);
  const base = {
    id: lookupId,
    ...(request.candidateId === undefined ? {} : { candidateId: request.candidateId }),
    ...(shown === '' ? {} : { host: untrustedText(shown, 'party') }),
  };
  const publish = (lookup: ScreenLookup): ScreenLookup => {
    try {
      deps.bus.publishScreen({
        scopeId: slug,
        meetingId,
        type: 'screen.lookup',
        audience: 'operator_only',
        data: {
          lookupId,
          state: lookup.state,
          ...(lookup.reason === undefined ? {} : { reason: lookup.reason }),
          ...(lookup.candidateId === undefined ? {} : { candidateId: lookup.candidateId }),
        },
        untrusted: {
          ...(lookup.host === undefined ? {} : { host: lookup.host }),
          ...(lookup.description === undefined ? {} : { description: lookup.description }),
        },
      });
    } catch {
      // An invalid event is counted by the bus; the lookup is still returned.
    }
    return lookup;
  };
  const refused = (reason: ScreenLookupReason) =>
    publish({ ...base, state: 'refused', reason, at: now().toISOString() });

  if (host === undefined) return refused('not_a_company');
  if (!deps.gate.may(slug, meetingId, 'lookup')) {
    const listening = deps.gate.listening(slug, meetingId);
    return refused(listening.state === 'stopped' ? listening.reason : 'not_in_call');
  }
  if (!deps.spend.may('lookup')) return refused('limit');
  deps.spend.charge('lookup', NO_USAGE);
  deps.wall.register(host);
  publish({ ...base, state: 'pending', at: now().toISOString() });

  let result: LookupResult;
  try {
    result = await deps.lookup.homepage(host);
  } catch {
    result = { kind: 'failed' };
  }
  const at = now().toISOString();
  if (result.kind === 'off') return refused('switched_off');
  if (result.kind === 'failed') return publish({ ...base, state: 'failed', reason: 'timeout', at });
  if (result.kind === 'nothing') return publish({ ...base, state: 'nothing', at });
  deps.wall.register(result.description);
  return publish({
    ...base,
    state: 'found',
    description: untrustedText(result.description, 'party'),
    at,
  });
}
