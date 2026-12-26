// The real SipControl (PANT-3025): LiveKit's SIP service on the local livekit-server, through livekit-server-sdk.
// It lives here because the LiveKit packages stay inside this folder (S1.111); `channel.phone-sip` sees the port.
import { type CreateSipOutboundTrunkOptions, RoomServiceClient, SipCallError, SipClient } from 'livekit-server-sdk';
import {
  SIP_RING_SECONDS,
  type SipControl,
  type SipTransport,
  sipRoomPrefix,
} from '../../channel/phone-sip/control.js';

const TRANSPORT: Record<SipTransport, number> = { udp: 1, tcp: 2, tls: 3 };

/** The SIP attribute livekit-sip puts the caller's number in. */
const CALLER_NUMBER = 'sip.phoneNumber';
/** The SIP attribute livekit-sip puts the called trunk number in. */
const CALLED_NUMBER = 'sip.trunkPhoneNumber';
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
      const called = found.attributes[CALLED_NUMBER];
      return { identity: found.identity, ...(number ? { number } : {}), ...(called ? { called } : {}) };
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
