import type { AdapterDescriptor, Scope } from '@cardea/conversation';
import { z } from 'zod';
import { bandwidthCallsGuide } from '../../provider-guides.js';
import { type PlivoWiring, plivoChannel, settingsSchema } from '../phone-plivo/adapter.js';
import { deepgram } from '../phone-plivo/media.js';
import { BANDWIDTH_CODECS, bandwidth, callbackPassword } from './protocol.js';

const settings = settingsSchema
  .pick({ numberE164: true, maxConcurrentCalls: true })
  .extend({ codec: z.enum(BANDWIDTH_CODECS).default(BANDWIDTH_CODECS[0]) });
export function bandwidthDescriptor(wire?: (scope: Scope) => Promise<PlivoWiring>): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: 'channel.phone-bandwidth',
    capability: 'channel',
    title: 'Phone (Bandwidth)',
    summary: 'Screen callers on Bandwidth and ask the operator to press 1 before connecting.',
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
    secrets: [
      {
        name: 'CLIENT_SECRET',
        purpose: 'Check that calls come from your Bandwidth account (copied from the number step).',
        required: true,
        receptionistOnly: true,
      },
      { name: 'DEEPGRAM_API_KEY', purpose: 'Deepgram API key', required: true, receptionistOnly: true },
    ],
    guide: bandwidthCallsGuide,
    wizardSteps: [
      {
        id: 'calls',
        title: 'Bandwidth calls',
        help: 'Bandwidth carries the call; Deepgram turns what callers say into text. Create a speech key at https://console.deepgram.com/. Cardea checks every Bandwidth request with a password it sets on your voice application.',
        fields: [
          { name: 'DEEPGRAM_API_KEY', label: 'Deepgram API key', kind: 'secret', required: true },
          { name: 'codec', kind: 'choice', choices: BANDWIDTH_CODECS, required: true, label: 'Call audio format' },
        ],
      },
    ],
    async doctor(ctx) {
      const missing = [];
      for (const name of ['CLIENT_SECRET', 'DEEPGRAM_API_KEY']) if (!(await ctx.hasSecret(name))) missing.push(name);
      if (missing.length)
        return [{ level: 'fail', message: `Missing ${missing.join(', ')}`, fix: 'Run Bandwidth setup.' }];
      return [{ level: 'ok', message: 'Bandwidth call credentials are set (offline check).' }];
    },
    async create(scope, value) {
      const { codec, ...line } = settings.parse(value ?? {});
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      if (!key || !wire) throw new Error('Bandwidth calls need the running service and a Deepgram key.');
      return plivoChannel(
        scope.id,
        settingsSchema.parse(line),
        await wire(scope),
        deepgram(key),
        async () => callbackPassword((await scope.secrets.get('CLIENT_SECRET'))?.reveal()),
        bandwidth(codec),
      );
    },
  };
}
