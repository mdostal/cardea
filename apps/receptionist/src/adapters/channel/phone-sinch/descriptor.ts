import type { AdapterDescriptor, Scope } from '@cardea/conversation';
import { sinchCallsGuide } from '../../provider-guides.js';
import { settingsSchema } from '../phone-plivo/adapter.js';
import { deepgram } from '../phone-plivo/media.js';
import { SINCH, type SinchWiring, sinchChannel } from './adapter.js';

const settings = settingsSchema.pick({ numberE164: true, maxConcurrentCalls: true });
/** Said in the wizard and by doctor: Sinch streams are a preview, and a dropped one ends the call. */
export const SINCH_STREAM_PREVIEW =
  'Sinch Voice API v2 streams are in public preview. If the stream to Cardea drops, Sinch ends the call; it does not reconnect.';
const fields = [{ name: 'DEEPGRAM_API_KEY', label: 'Deepgram API key' }];

export function sinchDescriptor(wire?: (scope: Scope) => Promise<SinchWiring>): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: SINCH,
    capability: 'channel',
    title: 'Phone (Sinch)',
    summary: 'Screen callers on Sinch and ask the operator to press 1 before connecting.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: settings,
    routes: [
      ...['voice', 'event'].map((pathSuffix) => ({
        kind: 'http' as const,
        method: 'POST' as const,
        pathSuffix,
        rawBody: true as const,
      })),
      { kind: 'ws', method: 'GET', pathSuffix: 'media' },
    ],
    secrets: fields.map(({ name, label }) => ({ name, purpose: label, required: true, receptionistOnly: true })),
    guide: sinchCallsGuide,
    wizardSteps: [
      {
        id: 'calls',
        title: 'Sinch calls',
        help: `Calls use the Sinch account and Voice service from the numbers step. Create a speech key at https://console.deepgram.com/. ${SINCH_STREAM_PREVIEW}`,
        fields: fields.map((f) => ({ ...f, kind: 'secret' as const, required: true })),
      },
    ],
    async doctor(ctx) {
      const missing = [];
      for (const { name } of fields) if (!(await ctx.hasSecret(name))) missing.push(name);
      return [
        ...(missing.length
          ? [{ level: 'fail' as const, message: `Missing ${missing.join(', ')}`, fix: 'Run Sinch setup.' }]
          : []),
        {
          level: 'warn',
          message: SINCH_STREAM_PREVIEW,
          fix: 'Keep a fallback line until Sinch streams are generally available.',
        },
      ];
    },
    async create(scope, value) {
      const line = settings.parse(value ?? {});
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      if (!key || !wire) throw new Error('Sinch calls need the running service and a Deepgram key.');
      return sinchChannel(settingsSchema.parse(line), await wire(scope), deepgram(key));
    },
  };
}
