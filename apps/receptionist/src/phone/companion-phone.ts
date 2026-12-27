// The inside assistant on a phone call Cardea put through to the operator (s18-phone-sit-in, decision 5 (a)). It
// listens to the forwarded call and writes private notes for the operator only; it never speaks on the call. The
// caller hears that an assistant is listening before the operator is connected, the same way as the recording
// notice. Nothing is offered on a carrier until a proof shows Cardea keeps a listening stream on a call it put
// through; a carrier with no passing proof gets no companion at all.
import { spokenFact } from './connect-whisper.js';

/** How a carrier would keep listening on a forwarded call, and where its proof stands. */
export interface ListenProof {
  /** The mechanism, from the carrier's documentation. */
  how: string;
  /** Whether Cardea builds the mechanism on this carrier's calls. */
  built: boolean;
  /**
   * Whether a live call proved the stream lasts through the forward. Only a live run sets this, together with the
   * entry of the same id in docs/live-checks.yaml.
   */
  proven: boolean;
  /** The entry in docs/live-checks.yaml that records the proof. */
  liveCheck: string;
}

/**
 * The proof per carrier. Recorded from the carriers' documentation; none is proven on a live call yet, so the
 * companion is offered on no carrier's calls today. A carrier missing here has no proof either.
 */
export const COMPANION_LISTEN_PROOFS: Readonly<Record<string, ListenProof>> = {
  'channel.phone-twilio': {
    how: "<Start><Transcription> on the caller's call before <Dial>, both tracks, events posted to a signed hook. Twilio documents that the session lasts until it is stopped or the call ends; that it lasts through <Dial> is not yet proven.",
    built: true,
    proven: false,
    liveCheck: 'companion-phone-twilio',
  },
  'channel.phone-plivo': {
    how: '<Stream keepCallAlive="false"> before <Dial> (candidate, not checked against the current documentation). Not built: no proof.',
    built: false,
    proven: false,
    liveCheck: 'companion-phone-plivo',
  },
  'channel.phone-telnyx': {
    how: '<Start><Transcription transcriptionCallback> in TeXML before <Dial> (candidate). Not built: no proof.',
    built: false,
    proven: false,
    liveCheck: 'companion-phone-telnyx',
  },
};

/** A carrier gets the companion only when its mechanism is built and its proof passed. */
export function companionProven(
  carrier: string,
  proofs: Readonly<Record<string, ListenProof>> = COMPANION_LISTEN_PROOFS,
): boolean {
  const proof = proofs[carrier];
  return proof?.built === true && proof.proven;
}

/** The longest assistant name the notice speaks. */
export const NOTICE_NAME_MAX = 40;

/** What the caller hears before the operator is connected. Fixed template; only the assistant's name varies. */
export function companionNoticeLine(name: string | undefined): string {
  const said = spokenFact(name, NOTICE_NAME_MAX);
  return `An automated note-taker${said === undefined ? '' : `, ${said},`} will listen to this call and take private notes for the person you called.`;
}

/** The call a companion would sit in. */
export interface CompanionCall {
  callSid: string;
  sessionId?: string | undefined;
}

/** Keep the carrier adapter independent of the meeting step and its protected settings. */
interface PhoneListeningStep {
  hear(line: { text: string }): void;
  stop(): void;
  settle(): Promise<void>;
}

export interface PhoneCompanionDeps {
  /** The carrier these calls come in on, e.g. `channel.phone-twilio`. */
  carrier: string;
  /** The proofs to read; the shipped table unless a test passes a stand-in. */
  proofs?: Readonly<Record<string, ListenProof>>;
  /** The setting `meetings.companion.phone_calls`. Off means no companion on any call. */
  enabled(): boolean | Promise<boolean>;
  /** The inside assistant; none means nobody to sit in. */
  assistant(): Promise<{ name: string } | undefined>;
  /**
   * The inside step for one call, its notes going to the operator only. Undefined when it cannot run (no model, no
   * notes allowed); the call goes on all the same.
   */
  step(call: CompanionCall): Promise<PhoneListeningStep | undefined>;
}

export interface PhoneCompanion {
  /** Whether this call gets a companion, and the notice the caller hears first. Never throws. */
  plan(call: CompanionCall): Promise<{ notice: string } | undefined>;
  /** The operator joined: the step starts hearing. */
  bridged(callSid: string): void;
  /** A final line from the carrier's stream. Heard only while the operator is on the call. Outside text. */
  heard(callSid: string, line: { text: string; caller: boolean }): void;
  /** The forward failed or the call ended: the step stops. */
  ended(callSid: string): void;
  /** Resolves once every step's model call under way is handled (tests and shutdown). */
  settle(): Promise<void>;
}

interface Session {
  step: Promise<PhoneListeningStep | undefined>;
  bridged: boolean;
  ended: boolean;
}

export function createPhoneCompanion(deps: PhoneCompanionDeps): PhoneCompanion {
  const sessions = new Map<string, Session>();
  const proofs = deps.proofs ?? COMPANION_LISTEN_PROOFS;

  return {
    async plan(call) {
      try {
        if (!companionProven(deps.carrier, proofs)) return undefined;
        if (!(await deps.enabled())) return undefined;
        const assistant = await deps.assistant();
        if (assistant === undefined) return undefined;
        const step = deps.step(call).catch(() => undefined);
        sessions.set(call.callSid, { step, bridged: false, ended: false });
        return { notice: companionNoticeLine(assistant.name) };
      } catch {
        // A companion that cannot start never holds up the forward.
        return undefined;
      }
    },
    bridged(callSid) {
      const session = sessions.get(callSid);
      if (session !== undefined && !session.ended) session.bridged = true;
    },
    heard(callSid, line) {
      const session = sessions.get(callSid);
      if (session === undefined || !session.bridged || session.ended) return;
      const text = line.text.replace(/\s+/g, ' ').trim();
      if (text === '') return;
      void session.step.then((step) => step?.hear({ text: `${line.caller ? 'Caller' : 'Operator'}: ${text}` }));
    },
    ended(callSid) {
      const session = sessions.get(callSid);
      if (session === undefined || session.ended) return;
      session.ended = true;
      void session.step.then((step) => step?.stop());
      sessions.delete(callSid);
    },
    async settle() {
      const steps = await Promise.all([...sessions.values()].map((s) => s.step));
      await Promise.all(steps.map((step) => step?.settle()));
    },
  };
}
