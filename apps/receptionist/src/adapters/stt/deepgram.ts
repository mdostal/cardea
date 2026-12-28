// The `stt.deepgram` descriptor (PANT-2932): a caller's speech to text with Deepgram's streaming API and the
// operator's own key, asked in its own wizard step.
import type {
  AdapterDescriptor,
  DoctorContext,
  DoctorFinding,
  Scope,
  SttAdapter,
  WizardStep,
} from '@cardea/conversation';
import { z } from 'zod';
import { deepgramPriceLine } from '../prices.js';
import { deepgramGuide } from '../provider-guides.js';
import { createDeepgramListener, DEEPGRAM_KEY_SECRET, STT_DEEPGRAM_ID } from './deepgram-listener.js';

export { DEEPGRAM_KEY_SECRET, STT_DEEPGRAM_ID } from './deepgram-listener.js';

export const DeepgramListenerSettingsSchema = z.strictObject({});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: 'api_key',
    title: 'Deepgram API key',
    help: [
      'Turns what callers say on a Plivo line into text, and speaks the replies when no voice is set.',
      'Create a key at https://console.deepgram.com and paste it here. It is stored in this receptionist’s',
      'secrets, never in settings, and is not shown again. What callers say is sent to Deepgram, which charges for it.',
      // What the key costs, before it is asked for (PANT-3164).
      deepgramPriceLine(),
    ].join('\n'),
    fields: [{ name: DEEPGRAM_KEY_SECRET, label: 'Deepgram API key', kind: 'secret', required: true }],
  },
]);

export const deepgramListener: AdapterDescriptor<'stt'> = Object.freeze({
  descriptorVersion: 1,
  id: STT_DEEPGRAM_ID,
  capability: 'stt',
  title: 'Deepgram speech to text',
  summary: 'Turns what callers say on a Plivo line into text with Deepgram and your own key.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: DeepgramListenerSettingsSchema,
  secrets: Object.freeze([
    {
      name: DEEPGRAM_KEY_SECRET,
      purpose: 'Deepgram API key used to hear callers on a Plivo line',
      required: true,
      receptionistOnly: true,
    },
  ]),
  guide: deepgramGuide,
  wizardSteps: STEPS,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(DEEPGRAM_KEY_SECRET))
      return [{ level: 'ok', message: `${STT_DEEPGRAM_ID}: API key is set` }];
    return [
      {
        level: 'fail',
        message: `${STT_DEEPGRAM_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} stt\` and enter a Deepgram API key.`,
      },
    ];
  },
  async create(scope: Scope, settings: unknown): Promise<SttAdapter> {
    DeepgramListenerSettingsSchema.parse(settings ?? {});
    return createDeepgramListener({ apiKey: await scope.secrets.get(DEEPGRAM_KEY_SECRET) });
  },
});
