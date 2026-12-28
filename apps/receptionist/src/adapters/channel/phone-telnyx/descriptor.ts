import type { AdapterDescriptor, Scope } from '@cardea/conversation';
import { z } from 'zod';
import { telnyxCallsGuide } from '../../provider-guides.js';
import { type PlivoWiring, plivoChannel, settingsSchema } from '../phone-plivo/adapter.js';
import { deepgram } from '../phone-plivo/media.js';
import { TELNYX_CODECS, TELNYX_TIER, TELNYX_TRANSFER, telnyx } from './protocol.js';

const settings = settingsSchema
  .pick({ numberE164: true, maxConcurrentCalls: true })
  .extend({ codec: z.enum(TELNYX_CODECS).default(TELNYX_CODECS[0]) });
const fields = [
  { name: 'PUBLIC_KEY', label: 'Telnyx public key' },
  { name: 'DEEPGRAM_API_KEY', label: 'Deepgram API key' },
];
export function telnyxDescriptor(wire?: (scope: Scope) => Promise<PlivoWiring>): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: 'channel.phone-telnyx',
    capability: 'channel',
    title: 'Phone (Telnyx)',
    summary: 'Screen callers on Telnyx and ask the operator to press 1 before connecting.',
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
    guide: telnyxCallsGuide,
    wizardSteps: [
      {
        id: 'calls',
        title: 'Telnyx calls',
        help: `Find the public key under Keys & Credentials, Public Key, in the Telnyx portal; Cardea checks every Telnyx request against it. Create a speech key at https://console.deepgram.com/. ${TELNYX_TIER}`,
        fields: [
          ...fields.map((f) => ({ ...f, kind: 'secret' as const, required: true })),
          { name: 'codec', kind: 'choice', choices: TELNYX_CODECS, required: true, label: 'Call audio format' },
        ],
      },
    ],
    async doctor(ctx) {
      const missing = [];
      for (const { name } of fields) if (!(await ctx.hasSecret(name))) missing.push(name);
      return [
        ...(missing.length
          ? [{ level: 'fail' as const, message: `Missing ${missing.join(', ')}`, fix: 'Run Telnyx setup.' }]
          : []),
        { level: 'warn', message: TELNYX_TIER, fix: 'Complete the Verified tier in the Telnyx portal.' },
        { level: 'warn', message: TELNYX_TRANSFER, fix: 'None needed; it is the carrier price.' },
      ];
    },
    async create(scope, value) {
      const { codec, ...line } = settings.parse(value ?? {});
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      if (!key || !wire) throw new Error('Telnyx calls need the running service and a Deepgram key.');
      return plivoChannel(
        scope.id,
        settingsSchema.parse(line),
        await wire(scope),
        deepgram(key),
        async () => (await scope.secrets.get('PUBLIC_KEY'))?.reveal(),
        telnyx(codec),
      );
    },
  };
}
