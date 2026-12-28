// The xAI live voice runtime's descriptor (PANT-3626, epic s28): xAI's Grok voice model hears the caller and
// speaks its own replies, on the Plivo phone path and in meetings, behind the same speech gate and governor as
// Gemini Live. It is offered only once its own safety run has passed (D38). The model is named by version and
// never as "latest": a pass belongs to one model.
import type { AdapterDescriptor, DoctorContext, DoctorFinding, Scope, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { unsafeRuntimeReason, XAI_LIVE_RUN_COMMAND, XAI_LIVE_RUNTIME } from '../../../safety/model-runs.js';
import { LLM_KEY_SECRET } from '../../llm/descriptor-common.js';
import { XAI_LIVE_PRICE } from '../../prices.js';
import { xaiKeyGuide, xaiLiveCost } from '../../provider-guides.js';
import { XAI_VOICES } from '../../tts/xai.js';
import { createGeminiLiveRuntime } from '../gemini-live/runtime.js';
import { createXaiLiveWire } from './wire.js';

export const XAI_LIVE_RUNTIME_ID = XAI_LIVE_RUNTIME;

/** The answer that copies the key of the receptionist's xAI voice instead of asking for one. */
export const XAI_LIVE_REUSE_FIELD = 'reuse_voice_account';

/** The default first. Kept open as a setting (D56), and a model with no pass is refused where it is chosen. */
export const XAI_LIVE_MODELS = Object.freeze(['grok-voice-3.0'] as const);

export const XAI_LIVE_PRIVACY_SENTENCE =
  "With xAI's live voice, xAI hears the callers' voices and answers them itself.";

export const XaiLiveSettingsSchema = z.strictObject({
  model: z
    .string()
    .trim()
    .regex(/^[\w.-]{1,128}$/, 'model must be one name')
    .refine(
      (model) => !/latest$/i.test(model),
      'name a model version, not "latest": a safety pass belongs to one model',
    )
    .default(XAI_LIVE_MODELS[0]),
  voice: z.enum(XAI_VOICES).default(XAI_VOICES[0]),
  /** `strict` holds every word until it was checked; `cut` plays at once and stops on a finding. */
  gate: z.enum(['strict', 'cut']).default('strict'),
});

const STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: XAI_LIVE_RUNTIME_ID,
    title: 'xAI live voice',
    help: [
      'xAI hears the caller and speaks its own replies, so answers come quickly and sound natural. Cardea holds every word until the receptionist’s rules checks have read it.',
      XAI_LIVE_PRIVACY_SENTENCE,
      `It costs about $${XAI_LIVE_PRICE.minute.toFixed(2)} a minute, several times what Cardea’s own way costs. It works on a Plivo phone line.`,
    ].join('\n'),
    fields: [
      { name: 'model', label: 'Live model', kind: 'choice', required: false, choices: [...XAI_LIVE_MODELS] },
      { name: 'voice', label: 'Live voice', kind: 'choice', required: false, choices: [...XAI_VOICES] },
      { name: 'gate', label: 'How replies are checked', kind: 'choice', required: false, choices: ['strict', 'cut'] },
    ],
  },
  {
    id: 'reuse',
    title: 'xAI API key for the live voice',
    help: 'If this receptionist already speaks with an xAI voice, answer yes to copy that key. Otherwise you paste one next.',
    fields: [{ name: XAI_LIVE_REUSE_FIELD, label: 'Copy the xAI voice key', kind: 'boolean', required: true }],
  },
  {
    id: 'api_key',
    title: 'xAI API key',
    help: 'Create a key at https://console.x.ai and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
    when: (answers) => answers[XAI_LIVE_REUSE_FIELD] === false,
  },
]);

function safetyFinding(): DoctorFinding {
  const refused = unsafeRuntimeReason(XAI_LIVE_RUNTIME, XAI_LIVE_MODELS[0]);
  return refused === undefined
    ? { level: 'ok', message: `${XAI_LIVE_RUNTIME}: its safety run passed` }
    : {
        level: 'warn',
        message: `${XAI_LIVE_RUNTIME}: ${refused}`,
        fix: `Run ${XAI_LIVE_RUN_COMMAND}, or choose carrier speech.`,
      };
}

export const xaiLiveDescriptor: AdapterDescriptor<'voice_runtime'> = {
  descriptorVersion: 1,
  id: XAI_LIVE_RUNTIME_ID,
  capability: 'voice_runtime',
  title: 'xAI live voice',
  summary: 'xAI hears and speaks on a Plivo phone line; Cardea checks every word before the caller hears it.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: XaiLiveSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'xAI API key used for this receptionist’s live voice calls', required: true },
  ]),
  guide: { ...xaiKeyGuide('API_KEY'), cost: xaiLiveCost },
  wizardSteps: STEPS,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    const key: DoctorFinding = (await ctx.hasSecret(LLM_KEY_SECRET))
      ? { level: 'ok', message: `${XAI_LIVE_RUNTIME_ID}: API key is set (offline check)` }
      : {
          level: 'fail',
          message: `${XAI_LIVE_RUNTIME_ID}: no API key is set`,
          fix: `Run \`cardea settings wizard ${ctx.scopeId} voice_runtime\` and enter an xAI API key.`,
        };
    return [key, safetyFinding()];
  },
  async create(scope: Scope, settings: unknown) {
    const { model, voice, gate } = XaiLiveSettingsSchema.parse(settings ?? {});
    const key = await scope.secrets.get(LLM_KEY_SECRET);
    return createGeminiLiveRuntime({
      runtimeId: XAI_LIVE_RUNTIME_ID,
      clock: { now: () => Date.now() },
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      },
      voice,
      gate,
      wire: async () => {
        const apiKey = key?.reveal();
        if (!apiKey) throw new Error(`${XAI_LIVE_RUNTIME_ID} has no API key`);
        return createXaiLiveWire({ apiKey, model });
      },
    });
  },
};
