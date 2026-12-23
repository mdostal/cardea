// The SIP trunk companies the setup knows by name (PANT-3025), Commio first. A preset only says where in
// the company's portal the operator finds the trunk host and the credentials, and how a forward leaves
// the call. The host itself is always what the operator typed: no carrier address is assumed here.
// Number purchase stays with the company's portal until a numbers adapter for it is built.

export const SIP_CARRIERS = ['commio', 'flowroute', 'didww', 'voipms', 'plivo-zentrunk', 'other'] as const;
export type SipCarrier = (typeof SIP_CARRIERS)[number];

/**
 * How a forward leaves the call. `bridge` dials the target over the outbound trunk into the caller's room,
 * which every trunk that takes outbound calls supports. `refer` hands the call back to the company with a SIP
 * REFER, which only some trunks accept.
 */
export const SIP_FORWARD_MODES = ['bridge', 'refer'] as const;
export type SipForwardMode = (typeof SIP_FORWARD_MODES)[number];

export interface SipCarrierPreset {
  readonly id: SipCarrier;
  readonly label: string;
  /** Where the trunk host and the credentials are, in the company's own words where we have them. */
  readonly where: string;
  readonly forwardMode: SipForwardMode;
}

const buyThere = 'Buy the number there too: buying it from setup is planned.';

export const SIP_CARRIER_PRESETS: Readonly<Record<SipCarrier, SipCarrierPreset>> = Object.freeze({
  commio: {
    id: 'commio',
    label: 'Commio',
    where: `In the Commio portal, create a SIP trunk that sends your number's calls to this machine, and copy the trunk host and its credentials. ${buyThere}`,
    forwardMode: 'bridge',
  },
  flowroute: {
    id: 'flowroute',
    label: 'Flowroute',
    where: `In the Flowroute portal, point your number's inbound route at this machine, and copy the outbound host and the API-generated SIP credentials. ${buyThere}`,
    forwardMode: 'bridge',
  },
  didww: {
    id: 'didww',
    label: 'DIDWW',
    where: `In the DIDWW portal, add a voice inbound trunk to this machine and a voice outbound trunk, and copy the outbound host and credentials. ${buyThere}`,
    forwardMode: 'bridge',
  },
  voipms: {
    id: 'voipms',
    label: 'voip.ms',
    where: `In the voip.ms portal, route your DID to this machine's SIP address, and copy the POP server you chose and the sub-account credentials. ${buyThere}`,
    forwardMode: 'bridge',
  },
  'plivo-zentrunk': {
    id: 'plivo-zentrunk',
    label: 'Plivo Zentrunk',
    where: `In the Plivo console under Zentrunk, create an inbound trunk to this machine and an outbound trunk, and copy the termination host and credentials. ${buyThere}`,
    forwardMode: 'bridge',
  },
  other: {
    id: 'other',
    label: 'Another SIP trunk',
    where: `Ask your SIP trunk company for the host that takes outbound calls and its credentials, and point your number's calls at this machine. ${buyThere}`,
    forwardMode: 'bridge',
  },
});
