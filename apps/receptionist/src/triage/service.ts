// Triage one inbound message and record what it decided (PANT-2942, S13.7, G23): a quarantine entry
// for quarantine_scam, and the events `triage.routed` and `triage.quarantined` in the message's
// session. The events hold ids, enums and flags only, never the sender's text. Each triage is also kept
// as its thread's latest for the Inbox page (PANT-2943), with the sender's text clipped and untrusted.
import type { NewConversationEvent, SessionRef } from '../events/types.js';
import type { Store } from '../store/sqlite.js';
import { recordInbound } from './inbound.js';
import { quarantineMessage, threadReleased } from './quarantine.js';
import { heldWhyOf, type Triage } from './triage.js';
import { SCAM_SIGNALS, type ScamSignal, type TriageDecision, type TriageInput } from './types.js';

export interface TriageRecordDeps {
  triage: Triage;
  /** The receptionist's own store. */
  store: Store;
  /** Publishes to the event bus; absent records nothing on the stream. */
  publish?: (event: NewConversationEvent) => unknown;
  /** The session the message belongs to; absent, the quarantine is still stored and nothing is published. */
  session?: SessionRef;
  now?: () => Date;
}

export interface TriageOutcome {
  decision: TriageDecision;
  /** Set when the message was quarantined. */
  quarantineId?: string;
}

/** Routes one message, with the operator's release of its thread taken into account. Records nothing. */
export async function decideTriage(
  deps: Pick<TriageRecordDeps, 'triage' | 'store'>,
  input: TriageInput,
): Promise<TriageDecision> {
  const released = await threadReleased(deps.store, input.channel.id, input.thread);
  return deps.triage.triage(input, { released });
}

/**
 * Records a decision (PANT-2985): `triage.routed` in the message's session, and for quarantine_scam the
 * quarantine entry and `triage.quarantined`. `routed: false` publishes the route only for a quarantine
 * (Spam is read for scam records only, G14).
 */
export async function recordTriage(
  deps: Omit<TriageRecordDeps, 'triage'>,
  input: TriageInput,
  decision: TriageDecision,
  opts: { routed?: boolean } = {},
): Promise<TriageOutcome> {
  const ref = deps.session;
  const publish = ref === undefined ? undefined : deps.publish;
  const quarantined = decision.route === 'quarantine_scam';
  // The Inbox keeps each routed thread's latest triage (PANT-2943). Spam read only for scams is not kept
  // unless it was quarantined, and a message with no session has nothing for the Inbox to open.
  if (ref !== undefined && (opts.routed !== false || quarantined)) {
    await recordInbound(deps.store, input, decision, ref.sessionId, deps.now?.());
  }
  if (opts.routed !== false || quarantined) {
    publish?.({
      ...(ref as SessionRef),
      type: 'triage.routed',
      data: {
        route: decision.route,
        held: decision.held,
        verified: decision.verified,
        seller: decision.seller,
        signals: decision.signals.map((s) => s.signal),
        classifier: decision.classifier,
        ...(decision.held ? { heldWhy: heldWhyOf(decision.notes) } : {}),
      },
    });
  }
  if (!quarantined) return { decision };
  const { id } = await quarantineMessage(deps.store, input, decision, deps.now?.());
  const scam = decision.signals
    .map((s) => s.signal)
    .filter((s): s is ScamSignal => (SCAM_SIGNALS as readonly string[]).includes(s));
  publish?.({
    ...(ref as SessionRef),
    type: 'triage.quarantined',
    data: { quarantineId: id, signals: scam, knownContact: input.contact !== undefined },
  });
  return { decision, quarantineId: id };
}

export async function triageMessage(deps: TriageRecordDeps, input: TriageInput): Promise<TriageOutcome> {
  return recordTriage(deps, input, await decideTriage(deps, input));
}
