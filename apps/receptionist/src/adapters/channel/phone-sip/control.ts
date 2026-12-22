// The slice of LiveKit's SIP service the SIP trunk channel uses (PANT-3025): the trunks and the dispatch rule
// that put each call to the operator's numbers in its own `sip-<slug>-` room, who called, and the forward.
// The real one talks to the local livekit-server; livekit-sip does the SIP and RTP. Tests use a fake.
import {
  type CreateSipOutboundTrunkOptions,
  RoomServiceClient,
  SipCallError,
  SipClient,
} from 'livekit-server-sdk';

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

const TRANSPORT: Record<SipTransport, number> = { udp: 1, tcp: 2, tls: 3 };

/** The SIP attribute livekit-sip puts the caller's number in. */
const CALLER_NUMBER = 'sip.phoneNumber';
/** The identity the dialled leg of a bridged forward joins under. */
const FORWARD_LEG = 'forward';

export function livekitSipControl(httpUrl: string, apiKey: string, apiSecret: string): SipControl {
  const sip = new SipClient(httpUrl, apiKey, apiSecret);
  const rooms = new RoomServiceClient(httpUrl, apiKey, apiSecret);
  return {
    async provision(spec) {
      const name = `cardea-${spec.slug}`;
      const numbers = [...spec.numbers];
      const inbound = await sip.createSipInboundTrunk(name, numbers, {
        allowedAddresses: [...spec.allowedAddresses],
        authUsername: spec.username,
        authPassword: spec.password,
      });
      const outbound = await sip.createSipOutboundTrunk(name, spec.host, numbers, {
        transport: TRANSPORT[spec.transport] as CreateSipOutboundTrunkOptions['transport'],
        authUsername: spec.username,
        authPassword: spec.password,
      });
      const rule = await sip.createSipDispatchRule(
        { type: 'individual', roomPrefix: sipRoomPrefix(spec.slug) },
        { name, trunkIds: [inbound.sipTrunkId] },
      );
      return {
        inboundTrunkId: inbound.sipTrunkId,
        outboundTrunkId: outbound.sipTrunkId,
        dispatchRuleId: rule.sipDispatchRuleId,
      };
    },
    async release(provisioned) {
      await Promise.allSettled([
        sip.deleteSipDispatchRule(provisioned.dispatchRuleId),
        sip.deleteSipTrunk(provisioned.inboundTrunkId),
        sip.deleteSipTrunk(provisioned.outboundTrunkId),
      ]);
    },
    async caller(room) {
      const found = (await rooms.listParticipants(room)).find(
        (p) => p.identity !== FORWARD_LEG && p.attributes?.[CALLER_NUMBER] !== undefined,
      );
      if (!found) return undefined;
      const number = found.attributes[CALLER_NUMBER];
      return { identity: found.identity, ...(number ? { number } : {}) };
    },
    async refer(room, identity, e164) {
      await sip.transferSipParticipant(room, identity, `tel:${e164}`);
    },
    async dial(room, outboundTrunkId, e164, from) {
      try {
        await sip.createSipParticipant(outboundTrunkId, e164, room, {
          ...(from ? { fromNumber: from } : {}),
          participantIdentity: FORWARD_LEG,
          waitUntilAnswered: true,
          ringingTimeout: SIP_RING_SECONDS,
        });
        return 'answered';
      } catch (error) {
        // A busy, declined or unanswered call is an answer of its own; anything else is a failure.
        if (error instanceof SipCallError) return 'not_answered';
        throw error;
      }
    },
    async bridged(room) {
      const present = await rooms.listParticipants(room);
      const caller = present.some((p) => p.identity !== FORWARD_LEG && p.attributes?.[CALLER_NUMBER] !== undefined);
      return caller && present.some((p) => p.identity === FORWARD_LEG);
    },
    deleteRoom: (room) => rooms.deleteRoom(room),
  };
}
