// The carrier-run speech runtime's descriptor (s1-carrier-speech-runtime):
// no secrets (the phone channel holds the carrier's credentials), two strict
// settings, one wizard step and an offline doctor.
import type { AdapterDescriptor, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { CARRIER_SPEECH_RUNTIME_ID, createCarrierSpeechRuntime } from './runtime.js';

/**
 * `greetingMode`: `welcome` has the carrier speak the receptionist's greeting
 * as it answers (the phone channel puts it in the relay instruction);
 * `silent` waits for the caller to speak first. `interruptible`: the caller
 * may talk over a reply.
 */
export const CarrierSpeechSettingsSchema = z.strictObject({
  greetingMode: z.enum(['welcome', 'silent']).default('welcome'),
  interruptible: z.boolean().default(true),
});
export type CarrierSpeechSettings = z.infer<typeof CarrierSpeechSettingsSchema>;

export const CARRIER_SPEECH_WIZARD_STEP: WizardStep = {
  id: CARRIER_SPEECH_RUNTIME_ID,
  title: 'Carrier speech',
  help: 'Twilio handles speech directly. Plivo uses Deepgram for transcription; replies are spoken by the receptionist’s text-to-speech adapter when one is set, otherwise by Deepgram. The Deepgram key is entered in the Plivo calls step.',
  fields: [
    {
      name: 'greetingMode',
      label: 'Greet the caller as soon as the call is answered',
      kind: 'choice',
      required: false,
      choices: ['welcome', 'silent'],
    },
    { name: 'interruptible', label: 'Let the caller talk over a reply', kind: 'boolean', required: false },
  ],
};

export const carrierSpeechDescriptor: AdapterDescriptor<'voice_runtime'> = {
  descriptorVersion: 1,
  id: CARRIER_SPEECH_RUNTIME_ID,
  capability: 'voice_runtime',
  title: 'Carrier speech',
  summary: 'The phone channel handles speech recognition and synthesis. Cardea answers each turn with text.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: CarrierSpeechSettingsSchema,
  secrets: [],
  wizardSteps: [CARRIER_SPEECH_WIZARD_STEP],
  async doctor() {
    return [
      {
        level: 'ok',
        message: 'The phone channel manages speech credentials.',
      },
    ];
  },
  async create(_scope, settings) {
    const parsed = CarrierSpeechSettingsSchema.parse(settings ?? {});
    return createCarrierSpeechRuntime({
      clock: { now: () => Date.now() },
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      },
      interruptible: parsed.interruptible,
    });
  },
};
