// The Gemini Live runtime's descriptor (PANT-2921, D16 to D19, D41, D45): strict settings, the Google
// key (copied from the receptionist's Google model on a yes), one wizard step with the two sentences
// the operator must read before choosing it (Google hears the callers; the Live models are previews),
// and an offline doctor. Choosing or changing it is an adapter change, which waits for approval in
// the terminal (D41). It runs on the Plivo phone path only in this version.
import type { AdapterDescriptor, DoctorContext, DoctorFinding, Scope, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import {
  GEMINI_LIVE_LLM,
  GEMINI_LIVE_RUN_COMMAND,
  GEMINI_LIVE_RUNTIME,
  latestPairRun,
  unsafeRuntimeReason,
} from '../../../safety/model-runs.js';
import { LLM_KEY_SECRET } from '../../llm/descriptor-common.js';
import { geminiLiveCost, googleKeyGuide } from '../../provider-guides.js';
import { GATE_MODES } from './gate.js';
import { createGeminiLiveRuntime, GEMINI_LIVE_RUNTIME_ID } from './runtime.js';
import { DEFAULT_LIVE_VOICE, GEMINI_LIVE_VOICES, liveVoiceName, liveVoiceRefusal } from './voices.js';
import { createLiveWire } from './wire.js';

/** The answer that copies the key of the receptionist's Google model instead of asking for one. */
export const GEMINI_LIVE_REUSE_FIELD = 'reuse_model_account';

/**
 * Live models that answer in audio only (PANT-2922 and PANT-3270, measured): Google closes a session that asks
 * one for text with code 1007, "the requested combination of response modalities (TEXT) is not supported", so
 * the `text_out` gate cannot run on them. A model not listed here is tried as asked.
 */
export const AUDIO_ONLY_LIVE_MODELS: readonly string[] = Object.freeze([
  'gemini-3.1-flash-live-preview',
  'gemini-3.8-live',
  'gemini-4-live',
]);

/** Why `text_out` is refused for a model that answers in audio only. */
export const textOutRefusal = (model: string): string =>
  `gate text_out needs a Live model that can answer in text; ${model} answers in audio only, so choose strict or cut`;

/** Live models, the default first. Kept open as a setting (D56): a newer Live model needs no code change. */
export const GEMINI_LIVE_MODELS = Object.freeze(['gemini-3.1-flash-live-preview'] as const);

/** The sentence that says Google hears the callers (L15, as D64 says it for mail). */
export const LIVE_PRIVACY_SENTENCE = "With Gemini Live, Google hears the callers' voices and answers them itself.";
/** The sentence that says the Live models are previews (L15). */
export const LIVE_PREVIEW_SENTENCE = 'The Gemini Live models are previews, so Google may change or withdraw them.';

const SINGLE_LINE_ID = /^[^\p{Cc}]+$/u;

export const GeminiLiveSettingsSchema = z
  .strictObject({
    model: z
      .string()
      .trim()
      .min(1, 'model must not be empty')
      .max(128, 'model must be at most 128 characters')
      .regex(SINGLE_LINE_ID, 'model must be a single line')
      .default(GEMINI_LIVE_MODELS[0]),
    /** The Live voice. Left out, the character's voice is used, else `Puck`. */
    voice: z
      .string()
      .trim()
      .min(1, 'voice must not be empty')
      .max(64, 'voice must be at most 64 characters')
      .superRefine((voice, ctx) => {
        if (liveVoiceName(voice) === undefined) {
          ctx.addIssue({ code: 'custom', message: liveVoiceRefusal(voice, `${GEMINI_LIVE_RUNTIME_ID} setting voice`) });
        }
      })
      .transform((voice) => liveVoiceName(voice) ?? voice)
      .optional(),
    /** The speech gate (grill L1, Q1): `strict` holds Live's audio until its words passed the guard. */
    gate: z.enum(GATE_MODES).default('strict'),
  })
  .superRefine((settings, ctx) => {
    if (settings.gate === 'text_out' && AUDIO_ONLY_LIVE_MODELS.includes(settings.model)) {
      ctx.addIssue({ code: 'custom', path: ['gate'], message: textOutRefusal(settings.model) });
    }
  });
export type GeminiLiveSettings = z.infer<typeof GeminiLiveSettingsSchema>;

/** The Live voice a receptionist uses: its setting, else `Puck`. */
export const liveVoiceOf = (settings: GeminiLiveSettings): string => settings.voice ?? DEFAULT_LIVE_VOICE;

export const GEMINI_LIVE_WIZARD_STEPS: readonly WizardStep[] = Object.freeze([
  {
    id: GEMINI_LIVE_RUNTIME_ID,
    title: 'Gemini Live voice',
    help: [
      'Gemini Live hears the caller and speaks its own replies on a Plivo phone line. Cardea holds every word it says until the receptionist’s rules checks have read it.',
      LIVE_PRIVACY_SENTENCE,
      LIVE_PREVIEW_SENTENCE,
      `Leave the voice blank to use the character's voice, or ${DEFAULT_LIVE_VOICE}. Lines that must be said word for word are spoken by the speech voice of the same name.`,
      'The check is strict by default: nothing is heard before it was checked. text_out has Live answer in text that the speech voice reads, on a Live model that can answer in text (the default model cannot); cut plays at once and stops on a finding.',
    ].join('\n'),
    fields: [
      { name: 'model', label: 'Live model', kind: 'choice', required: false, choices: [...GEMINI_LIVE_MODELS] },
      { name: 'voice', label: 'Live voice', kind: 'choice', required: false, choices: [...GEMINI_LIVE_VOICES] },
      { name: 'gate', label: 'How replies are checked', kind: 'choice', required: false, choices: [...GATE_MODES] },
    ],
  },
  {
    id: 'reuse',
    title: 'Google API key for Live',
    help: 'If this receptionist already uses a Google Gemini model, answer yes to copy that key. Otherwise you paste one next.',
    fields: [{ name: GEMINI_LIVE_REUSE_FIELD, label: 'Copy the Google model key', kind: 'boolean', required: true }],
  },
  {
    id: 'api_key',
    title: 'Google API key',
    help: 'Create a key at https://aistudio.google.com/apikey and paste it here. It is stored in this receptionist’s secrets, never in settings, and is not shown again.',
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: true }],
    when: (answers) => answers[GEMINI_LIVE_REUSE_FIELD] === false,
  },
]);

/** Where the Live pair stands in the safety-run ledger (PANT-2922, D82): one finding for the doctor. */
export function liveSafetyFinding(model: string = GEMINI_LIVE_MODELS[0]): DoctorFinding {
  const refused = unsafeRuntimeReason(GEMINI_LIVE_RUNTIME, model);
  if (refused !== undefined) {
    return {
      level: 'warn',
      message: `${GEMINI_LIVE_RUNTIME}: ${refused}`,
      fix: `Run ${GEMINI_LIVE_RUN_COMMAND}, or choose carrier speech.`,
    };
  }
  const latest = latestPairRun({ runtime: GEMINI_LIVE_RUNTIME, llm: GEMINI_LIVE_LLM, model });
  if (latest?.stale) {
    return {
      level: 'note',
      message: `${GEMINI_LIVE_RUNTIME}: its last safety run (${latest.run.date}) was on other rules or another monitor, so a rerun is due`,
      fix: `Run ${GEMINI_LIVE_RUN_COMMAND} from a Cardea source checkout.`,
    };
  }
  return { level: 'ok', message: `${GEMINI_LIVE_RUNTIME}: its safety run passed on ${latest?.run.date ?? 'record'}` };
}

export const geminiLiveDescriptor: AdapterDescriptor<'voice_runtime'> = {
  descriptorVersion: 1,
  id: GEMINI_LIVE_RUNTIME_ID,
  capability: 'voice_runtime',
  title: 'Gemini Live',
  summary: 'Gemini Live hears and speaks on a Plivo phone line; Cardea checks every word before the caller hears it.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: GeminiLiveSettingsSchema,
  secrets: Object.freeze([
    { name: LLM_KEY_SECRET, purpose: 'Google API key used for this receptionist’s Gemini Live calls', required: true },
  ]),
  guide: googleKeyGuide('API_KEY', geminiLiveCost),
  wizardSteps: GEMINI_LIVE_WIZARD_STEPS,
  async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
    if (await ctx.hasSecret(LLM_KEY_SECRET)) {
      return [
        { level: 'ok', message: `${GEMINI_LIVE_RUNTIME_ID}: API key is set (offline check)` },
        liveSafetyFinding(),
      ];
    }
    return [
      {
        level: 'fail',
        message: `${GEMINI_LIVE_RUNTIME_ID}: no API key is set`,
        fix: `Run \`cardea settings wizard ${ctx.scopeId} voice_runtime\` and enter a Google API key, or copy the model's.`,
      },
      liveSafetyFinding(),
    ];
  },
  async create(scope: Scope, settings: unknown) {
    const parsed = GeminiLiveSettingsSchema.safeParse(settings ?? {});
    if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => issue.message).join(' '));
    const key = await scope.secrets.get(LLM_KEY_SECRET);
    return createGeminiLiveRuntime({
      clock: { now: () => Date.now() },
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      },
      voice: liveVoiceOf(parsed.data),
      gate: parsed.data.gate,
      wire: async () => {
        const apiKey = key?.reveal();
        if (!apiKey) throw new Error(`${GEMINI_LIVE_RUNTIME_ID} has no API key`);
        return createLiveWire({ apiKey, model: parsed.data.model });
      },
    });
  },
};
