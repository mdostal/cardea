// The SIP trunk phone channel (PANT-3025, D29, D33): calls arrive over the operator's SIP trunk and run on the
// LiveKit voice runtime's own SIP support (livekit-sip), not on a SIP stack of ours. The operator gives the
// trunk host, the numbers on it and, at the terminal, the trunk's credentials. Carrier presets name where
// those are; buying a number stays with the company's portal for now (`numbers.sip-trunk`).
//
// The channel answers nothing by itself: `cardea start` hands the line to the receptionist's LiveKit pair,
// which sets the trunk up on its server and gives each call's room to the line (see `calls.ts`).
import type { AdapterDescriptor, Scope } from '@cardea/conversation';
import { z } from 'zod';
import type { ForwardResult, LiveChannelAdapter } from '../../../contracts/index.js';
import { LIVEKIT_RUNTIME_ID } from '../../voice-runtime/livekit/runtime.js';
import { createSipLine, type SipLine } from './calls.js';
import { SIP_TRANSPORTS } from './control.js';
import { SIP_CARRIER_PRESETS, SIP_CARRIERS, SIP_FORWARD_MODES } from './presets.js';

export const PHONE_SIP_ID = 'channel.phone-sip';
export const SIP_USERNAME = 'SIP_USERNAME';
export const SIP_PASSWORD = 'SIP_PASSWORD';

const e164 = z.string().regex(/^\+[1-9]\d{1,14}$/);
/** A host name or IPv4 address, with an optional port; no scheme, no path. */
const host = z
  .string()
  .regex(/^[A-Za-z0-9.-]+(:\d{1,5})?$/, 'Give the host only, like sip.example.com or sip.example.com:5060');
const address = z.string().regex(/^[0-9A-Fa-f:.]+(\/\d{1,3})?$/, 'Give an IP address or a CIDR range');

/** Where the SIP bridge listens; the company sends the calls here. */
export const SipBridgeSchema = z.strictObject({
  /** The livekit-sip binary Cardea runs beside the server; absent, the operator runs it. */
  binary: z.string().min(1).optional(),
  /** The Redis the server and the bridge share; LiveKit's SIP service needs one. */
  redisAddress: z.string().min(1).default('127.0.0.1:6379'),
  sipPort: z.number().int().min(1).max(65535).default(5060),
  rtpPortStart: z.number().int().min(1024).max(65535).default(10000),
  rtpPortEnd: z.number().int().min(1024).max(65535).default(20000),
});
export type SipBridgeSettings = z.infer<typeof SipBridgeSchema>;

export const SipSettingsSchema = z.strictObject({
  carrier: z.enum(SIP_CARRIERS).default('commio'),
  trunkHost: host,
  numbers: z.array(e164).min(1),
  transport: z.enum(SIP_TRANSPORTS).default('udp'),
  /** The company's signalling addresses; empty takes any call that authenticates. */
  allowedAddresses: z.array(address).default([]),
  /** Absent: the carrier preset's. */
  forwardMode: z.enum(SIP_FORWARD_MODES).optional(),
  maxConcurrentCalls: z.number().int().min(1).max(20).default(3),
  bridge: SipBridgeSchema.prefault({}),
});
export type SipSettings = z.infer<typeof SipSettingsSchema>;

/** The parts of the answers that are lists: comma or space separated. */
export function splitList(text: string | undefined): string[] {
  return (text ?? '').split(/[\s,]+/).filter((part) => part !== '');
}

/** What `cardea start` gets from a receptionist whose channel is the SIP trunk. */
export interface SipChannel extends LiveChannelAdapter {
  readonly line: SipLine;
  readonly bridge: SipBridgeSettings;
}

const notHere = 'SIP calls are answered by the LiveKit voice runtime under cardea start.';

export function sipChannel(settings: SipSettings, username: string, password: string, slug: string): SipChannel {
  const line = createSipLine({
    trunk: {
      slug,
      host: settings.trunkHost,
      transport: settings.transport,
      numbers: settings.numbers,
      username,
      password,
      allowedAddresses: settings.allowedAddresses,
    },
    forwardMode: settings.forwardMode ?? SIP_CARRIER_PRESETS[settings.carrier].forwardMode,
    maxConcurrentCalls: settings.maxConcurrentCalls,
  });
  return {
    traits: { kind: 'live', features: ['audio'] },
    line,
    bridge: settings.bridge,
    async run() {
      throw new Error(notHere);
    },
    // A forward is the line's own, at the end of the conversation the engine chose it in.
    async forward(_sessionId, target): Promise<ForwardResult> {
      return { targetId: target.id, mode: 'cold', reached: 'no' };
    },
    dispose: () => line.close(),
  };
}

const wizardHelp = SIP_CARRIERS.map((id) => `${SIP_CARRIER_PRESETS[id].label}: ${SIP_CARRIER_PRESETS[id].where}`);

export function phoneSipDescriptor(): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: PHONE_SIP_ID,
    capability: 'channel',
    title: 'Phone (SIP trunk)',
    summary:
      'Screen callers who reach your number over a SIP trunk (Commio, Flowroute, DIDWW, voip.ms, Plivo Zentrunk or another), and forward them.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: SipSettingsSchema,
    secrets: [
      { name: SIP_USERNAME, purpose: 'SIP trunk username', required: true, receptionistOnly: true },
      { name: SIP_PASSWORD, purpose: 'SIP trunk password', required: true, receptionistOnly: true },
    ],
    wizardSteps: [
      {
        id: 'trunk',
        title: 'SIP trunk',
        help: [
          'Calls reach this machine over your SIP trunk and run on the LiveKit voice runtime.',
          ...wizardHelp,
        ].join('\n'),
        fields: [
          { name: 'carrier', kind: 'choice', label: 'SIP trunk company', required: true, choices: SIP_CARRIERS },
          { name: 'trunk_host', kind: 'text', label: 'Trunk host (for calls out and forwards)', required: true },
          { name: 'numbers', kind: 'text', label: 'Numbers on the trunk, in +E.164, comma separated', required: true },
          { name: 'transport', kind: 'choice', label: 'SIP transport', required: true, choices: SIP_TRANSPORTS },
          {
            name: 'forward_mode',
            kind: 'choice',
            label: 'How a forward leaves',
            required: true,
            choices: SIP_FORWARD_MODES,
          },
          { name: SIP_USERNAME, kind: 'secret', label: 'SIP trunk username', required: true },
          { name: SIP_PASSWORD, kind: 'secret', label: 'SIP trunk password', required: true },
        ],
        check(answers) {
          const numbers = splitList(answers.numbers as string | undefined);
          if (numbers.length === 0 || !numbers.every((n) => e164.safeParse(n).success))
            return 'Give each number in +E.164, like +17205550100.';
          if (!host.safeParse(answers.trunk_host).success)
            return 'Give the trunk host only, like sip.example.com or sip.example.com:5060.';
          return undefined;
        },
      },
    ],
    async doctor(ctx) {
      const missing = [];
      for (const name of [SIP_USERNAME, SIP_PASSWORD]) if (!(await ctx.hasSecret(name))) missing.push(name);
      return [
        ...(missing.length
          ? [{ level: 'fail' as const, message: `Missing ${missing.join(', ')}`, fix: 'Run the SIP trunk setup.' }]
          : [{ level: 'ok' as const, message: 'SIP trunk credentials are set (offline check).' }]),
        {
          level: 'warn',
          message: `SIP calls need the ${LIVEKIT_RUNTIME_ID} voice runtime, Redis and livekit-sip reachable from your trunk company.`,
          fix: 'See the SIP trunk section of docs/adapters.md.',
        },
      ];
    },
    async create(scope: Scope, value) {
      const settings = SipSettingsSchema.parse(value ?? {});
      const username = (await scope.secrets.get(SIP_USERNAME))?.reveal();
      const password = (await scope.secrets.get(SIP_PASSWORD))?.reveal();
      if (!username || !password) throw new Error('Set up the SIP trunk credentials in the setup wizard.');
      return sipChannel(settings, username, password, scope.id);
    },
  };
}
