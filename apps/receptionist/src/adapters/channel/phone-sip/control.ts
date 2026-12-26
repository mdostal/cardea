// The slice of LiveKit's SIP service the SIP trunk channel uses (PANT-3025): the trunks and the dispatch rule
// that put each call to the operator's numbers in its own `sip-<slug>-` room, who called, and the forward.
// The real one (`voice-runtime/livekit/sip-control.ts`) talks to the local livekit-server; livekit-sip does the
// SIP and RTP. Tests use a fake.

export const SIP_TRANSPORTS = ['udp', 'tcp', 'tls'] as const;
export type SipTransport = (typeof SIP_TRANSPORTS)[number];

/** The trunk as the operator set it up; the credentials are revealed only for the call to the server. */
export interface SipTrunkSpec {
  slug: string;
  host: string;
  transport: SipTransport;
  numbers: readonly string[];
  username: string;
  password: string;
  /** The addresses the company's calls come from; empty takes calls that authenticate, from anywhere. */
  allowedAddresses: readonly string[];
}

export interface SipProvisioned {
  inboundTrunkId: string;
  outboundTrunkId: string;
  dispatchRuleId: string;
}

/** The caller as the SIP bridge reports them: the participant's identity and the number it says. */
export interface SipCaller {
  identity: string;
  /** The caller's number as the INVITE gave it; absent for a withheld number. Untrusted. */
  number?: string;
  /** The number on the trunk that was called (PANT-3521). */
  called?: string;
}

export type DialResult = 'answered' | 'not_answered';

export interface SipControl {
  provision(spec: SipTrunkSpec): Promise<SipProvisioned>;
  release(provisioned: SipProvisioned): Promise<void>;
  /** The SIP participant in a room, once the bridge has put it there. */
  caller(room: string): Promise<SipCaller | undefined>;
  /** Hands the call back to the company with a REFER to `e164`. Resolves once the company took it. */
  refer(room: string, identity: string, e164: string): Promise<void>;
  /** Dials `e164` over the outbound trunk into the caller's room and waits for an answer. */
  dial(room: string, outboundTrunkId: string, e164: string, from: string | undefined): Promise<DialResult>;
  /** Whether the caller and the dialled target are both still in the room. */
  bridged(room: string): Promise<boolean>;
  deleteRoom(room: string): Promise<void>;
}

/** The room prefix of one receptionist's SIP calls. */
export function sipRoomPrefix(slug: string): string {
  return `sip-${slug}-`;
}

/** How long a forward rings before it counts as not answered. */
export const SIP_RING_SECONDS = 25;
