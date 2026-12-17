// Triage one inbound message and record what it decided (PANT-2942, S13.7, G23): a quarantine entry
// for quarantine_scam, and the events `triage.routed` and `triage.quarantined` in the message's
// session. The events hold ids, enums and flags only, never the sender's text. Each triage is also kept
// as its thread's latest for the Inbox page (PANT-2943), with the sender's text clipped and untrusted.
import type { NewConversationEvent, SessionRef } from '../events/types.js';
import type { Store } from '../store/sqlite.js';
import { recordInbound } from './inbound.js';
import { quarantineMessage, threadReleased } from './quarantine.js';
import type { Triage } from './triage.js';
import { SCAM_SIGNALS, type ScamSignal, type TriageDecision, type TriageInput } from './types.js';

export interface TriageRecordDeps {
  triage: Triage;
  /** The receptionist's own store. */
  store: Store;
  /** Publishes to the event bus; absent records nothing on the stream. */
  publish?: (event: NewConversationEvent) => unknown;
  /** The session the message belongs to. */
  session: SessionRef;
  now?: () => Date;
}

export interface TriageOutcome {
  decision: TriageDecision;
  /** Set when the message was quarantined. */
  quarantineId?: string;
}

export async function triageMessage(deps: TriageRecordDeps, input: TriageInput): Promise<TriageOutcome> {
  const released = await threadReleased(deps.store, input.channel.id, input.thread);
  const decision = await deps.triage.triage(input, { released });
  const ref = deps.session;
  await recordInbound(deps.store, input, decision, ref.sessionId, deps.now?.());
  deps.publish?.({
    ...ref,
    type: 'triage.routed',
    data: {
      route: decision.route,
      held: decision.held,
      verified: decision.verified,
      seller: decision.seller,
      signals: decision.signals.map((s) => s.signal),
      classifier: decision.classifier,
    },
  });
  if (decision.route !== 'quarantine_scam') return { decision };
  const { id } = await quarantineMessage(deps.store, input, decision, deps.now?.());
  const scam = decision.signals
    .map((s) => s.signal)
    .filter((s): s is ScamSignal => (SCAM_SIGNALS as readonly string[]).includes(s));
  deps.publish?.({
    ...ref,
    type: 'triage.quarantined',
    data: { quarantineId: id, signals: scam, knownContact: input.contact !== undefined },
  });
  return { decision, quarantineId: id };
}
