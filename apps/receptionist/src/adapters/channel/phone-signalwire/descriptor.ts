import type { AdapterDescriptor, Scope } from '@cardea/conversation';
import { z } from 'zod';
import { deepgramPriceLine } from '../../prices.js';
import { signalwireCallsGuide } from '../../provider-guides.js';
import { type PlivoWiring, plivoChannel, settingsSchema } from '../phone-plivo/adapter.js';
import { deepgram } from '../phone-plivo/media.js';
import { signalWire } from './protocol.js';

const codecs = ['PCMU@8000h', 'L16@16000h'] as const;
const settings = settingsSchema
  .pick({ numberE164: true, maxConcurrentCalls: true })
  .extend({ codec: z.enum(codecs).default(codecs[0]) });
const vetting =
  'SignalWire signs forwarded calls with C attestation until it vets your account. Ask SignalWire for vetting before turning on forwarding.';
const fields = [
  { name: 'SIGNING_KEY', label: 'SignalWire signing key' },
  { name: 'DEEPGRAM_API_KEY', label: 'Deepgram API key' },
];
export function signalWireDescriptor(wire?: (scope: Scope) => Promise<PlivoWiring>): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: 'channel.phone-signalwire',
    capability: 'channel',
    title: 'Phone (SignalWire)',
    summary: 'Screen callers on SignalWire and ask the operator to press 1 before connecting.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: settings,
    routes: [
      ...['voice', 'action', 'confirm', 'accept', 'result'].map((pathSuffix) => ({
        kind: 'http' as const,
        method: 'POST' as const,
        pathSuffix,
        rawBody: true as const,
      })),
      { kind: 'ws', method: 'GET', pathSuffix: 'media' },
    ],
    secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
    guide: signalwireCallsGuide,
    wizardSteps: [
      {
        id: 'calls',
        title: 'SignalWire calls',
        help: `Find the signing key under API Credentials in your Space. Create a speech key at https://console.deepgram.com/. ${deepgramPriceLine()} ${vetting}`,
        fields: [
          ...fields.map((f) => ({ ...f, kind: 'secret' as const, required: true })),
          { name: 'codec', kind: 'choice', choices: codecs, required: true, label: 'Call audio format' },
        ],
      },
    ],
    async doctor(ctx) {
      const missing = [];
      for (const { name } of fields) if (!(await ctx.hasSecret(name))) missing.push(name);
      return [
        ...(missing.length
          ? [{ level: 'fail' as const, message: `Missing ${missing.join(', ')}`, fix: 'Run SignalWire setup.' }]
          : []),
        { level: 'warn', message: vetting, fix: 'Ask SignalWire for account vetting.' },
      ];
    },
    async create(scope, value) {
      const { codec, ...line } = settings.parse(value ?? {});
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      if (!key || !wire) throw new Error('SignalWire calls need the running service and a Deepgram key.');
      return plivoChannel(
        scope.id,
        settingsSchema.parse(line),
        await wire(scope),
        deepgram(key),
        async () => (await scope.secrets.get('SIGNING_KEY'))?.reveal(),
        signalWire(codec),
      );
    },
  };
}
