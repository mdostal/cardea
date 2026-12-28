// The LiveKit voice runtime's descriptor (s1-livekit-runtime): strict
// settings, receptionist-only keys, the wizard steps for the speech
// provider and the local server binary, and an offline doctor. The speech
// provider is OpenAI or a speech server of your own (PANT-3460); the doctor
// cannot read settings, so the speech checks are `speechFindings`, which the
// home's doctor calls with the stored settings.
//
// The doctor gets no settings and no home (DoctorContext), so this is a
// factory: the composition root can hand it the receptionist's `serverBinary`
// setting; without one the pinned binary under the home is checked. The home
// is the receptionist directory's grandparent (`<home>/receptionists/<slug>`).
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import type { AdapterDescriptor, DoctorContext, DoctorFinding, Scope, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { binaryPath } from '../../../tunnel/binary.js';
import type { CloudflaredPins } from '../../../tunnel/pins.js';
import { baseUrlCheck, baseUrlSchema } from '../../llm/openai-compatible.js';
import { openaiKeyGuide } from '../../provider-guides.js';
import { liveKitPhone, type PhoneRooms } from './phone.js';
import { LIVEKIT_SERVER_PINS } from './pins.js';
import { createLiveKitRuntime, LIVEKIT_RUNTIME_ID, type RoomControl } from './runtime.js';
import {
  AUDIO_STAYS,
  AUDIO_TO_OPENAI,
  audioReceiver,
  type Fetch,
  LOCAL_SPEECH,
  speechHost,
  speechServerReachable,
  unreachableSpeech,
} from './speech-server.js';

/** The speech provider's key; the same name the OpenAI plugin reads. */
export const SPEECH_KEY_SECRET = 'OPENAI_API_KEY';

/** The optional key of a speech server of your own; the OpenAI key is never sent to it. */
export const SPEECH_SERVER_KEY_SECRET = 'SPEECH_SERVER_KEY';

/**
 * The speech providers this build offers. OpenAI first: one key for the model and the voice. Then a
 * server that speaks the OpenAI audio API at an address you give, on your own computer or server.
 */
export const SPEECH_PROVIDERS = ['openai', LOCAL_SPEECH] as const;
export type SpeechProvider = (typeof SPEECH_PROVIDERS)[number];

const SPEECH_DEFAULTS = Object.freeze({
  sttModel: 'gpt-4o-mini-transcribe',
  ttsModel: 'gpt-4o-mini-tts',
  ttsVoice: 'alloy',
});

/** The OpenAI voices the plugin accepts (@livekit/agents-plugin-openai 1.12.0). */
export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];

/**
 * `stt` and `tts`: the speech provider and its model and voice. `endpointingDelayMs`: how long a pause
 * ends the caller's turn (plain voice-activity endpointing; no turn-detector model). `serverBinary`:
 * the absolute path of a livekit-server the operator installed, or null for the pinned one the wizard
 * fetches into the home.
 */
export const LiveKitSettingsSchema = z
  .strictObject({
    stt: z
      .strictObject({
        provider: z.enum(SPEECH_PROVIDERS).default('openai'),
        model: z.string().min(1).max(100).default(SPEECH_DEFAULTS.sttModel),
      })
      .default({ provider: 'openai', model: SPEECH_DEFAULTS.sttModel }),
    tts: z
      .strictObject({
        provider: z.enum(SPEECH_PROVIDERS).default('openai'),
        model: z.string().min(1).max(100).default(SPEECH_DEFAULTS.ttsModel),
        voice: z.string().min(1).max(50).default(SPEECH_DEFAULTS.ttsVoice),
      })
      .default({ provider: 'openai', model: SPEECH_DEFAULTS.ttsModel, voice: SPEECH_DEFAULTS.ttsVoice }),
    endpointingDelayMs: z.number().int().min(100).max(3000).default(500),
    serverBinary: z
      .string()
      .min(1)
      .max(4096)
      .refine(isAbsolute, 'serverBinary must be an absolute path')
      .nullable()
      .default(null),
    /** The address of a speech server of your own: the same rules as a local model's (PANT-3460). */
    speechServer: z.strictObject({ baseUrl: baseUrlSchema }).optional(),
  })
  .superRefine((settings, ctx) => {
    if (settings.stt.provider !== settings.tts.provider)
      ctx.addIssue({
        code: 'custom',
        path: ['tts', 'provider'],
        message: 'stt and tts must use the same speech provider',
      });
    if (settings.stt.provider === LOCAL_SPEECH && settings.speechServer === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['speechServer'],
        message: 'a speech server of your own needs its address',
      });
  });
export type LiveKitSettings = z.infer<typeof LiveKitSettingsSchema>;

/**
 * The key the speech provider of `settings` uses, and whether it must be set: OpenAI's key for OpenAI;
 * for a speech server of your own its own key, which it may not need. Unreadable settings count as OpenAI.
 */
export function speechKeyOf(settings: unknown): { name: string; required: boolean } {
  const parsed = LiveKitSettingsSchema.safeParse(settings ?? {});
  return parsed.success && parsed.data.stt.provider === LOCAL_SPEECH
    ? { name: SPEECH_SERVER_KEY_SECRET, required: false }
    : { name: SPEECH_KEY_SECRET, required: true };
}

/** Whether the adapter's own answers chose a speech server of your own; no answer is OpenAI. */
export const localSpeechChosen = (answers: Readonly<Record<string, unknown>>): boolean =>
  answers.stt_provider === LOCAL_SPEECH;

/** The wizard's speech provider choice; it also states the limits of the local voice path. */
export const SPEECH_PROVIDER_STEP: WizardStep = {
  id: 'speech_provider',
  title: 'Speech provider',
  help: [
    'The speech provider transcribes browser voice and Plivo callers and speaks the replies.',
    `OpenAI: ${AUDIO_TO_OPENAI}`,
    `Your own speech server: ${AUDIO_STAYS} It must speak the OpenAI audio API.`,
    'The receptionist keeps a transcript and no audio recording.',
    'The browser page simulates forwards. On Plivo, a forward dials the configured number.',
  ].join('\n'),
  fields: [
    { name: 'stt_provider', label: 'Speech provider', kind: 'choice', required: true, choices: [...SPEECH_PROVIDERS] },
  ],
};

/** OpenAI's voices; a speech server of your own names its voice on its own page. */
export const SPEECH_VOICE_STEP: WizardStep = {
  id: 'speech_voice',
  title: 'OpenAI voice',
  help: 'The voice OpenAI speaks the replies in.',
  fields: [{ name: 'tts_voice', label: 'Voice', kind: 'choice', required: false, choices: OPENAI_VOICES }],
  when: (answers) => !localSpeechChosen(answers),
};

/** The key step. Adapters read only their own secrets, so copying the model's key is an explicit yes here. */
export const SPEECH_KEY_STEP: WizardStep = {
  id: 'speech_key',
  title: 'OpenAI API key for speech',
  help: [
    'Paste an OpenAI API key for speech to text and text to speech (create one at https://platform.openai.com/api-keys).',
    'If this receptionist already uses an OpenAI model, answer yes to copy that key instead. The key is stored',
    'in this receptionist’s secrets, never in settings, and is not shown again.',
  ].join('\n'),
  fields: [
    { name: 'reuse_model_for_speech', label: 'Copy the OpenAI model key', kind: 'boolean', required: false },
    { name: SPEECH_KEY_SECRET, label: 'API key', kind: 'secret', required: false },
  ],
  check: (answers) =>
    answers.reuse_model_for_speech === true ||
    (typeof answers[SPEECH_KEY_SECRET] === 'string' && answers[SPEECH_KEY_SECRET] !== '')
      ? undefined
      : 'Paste a key, or answer yes to copy the model key.',
  // A speech server of your own needs no OpenAI key (PANT-3460).
  when: (answers) => !localSpeechChosen(answers),
};

/** A speech server of your own: its address, its two models, its voice and an optional key. */
export const SPEECH_SERVER_STEP: WizardStep = {
  id: 'speech_server',
  title: 'Your speech server',
  help: [
    `${AUDIO_STAYS} Cardea sends it the audio and never uses OpenAI instead.`,
    'Type the address of a server that speaks the OpenAI audio API (/v1/audio/transcriptions and /v1/audio/speech).',
    'For a server on this computer, an address that starts with http://localhost works. A server on another computer needs https.',
    'Name the speech to text model, the text to speech model and the voice as your server calls them.',
    'Leave the key empty when your server asks for none. It is stored in this receptionist’s secrets, never in settings.',
  ].join('\n'),
  fields: [
    { name: 'baseUrl', label: 'Address of the speech server', kind: 'text', required: true },
    { name: 'stt_model', label: 'Speech to text model', kind: 'text', required: true },
    { name: 'tts_model', label: 'Text to speech model', kind: 'text', required: true },
    { name: 'tts_voice_name', label: 'Voice', kind: 'text', required: true },
    { name: SPEECH_SERVER_KEY_SECRET, label: 'Key of the speech server (optional)', kind: 'secret', required: false },
  ],
  when: localSpeechChosen,
  check: (answers) => {
    const address = baseUrlCheck(answers.baseUrl, 'Type the address of the speech server.');
    if (address !== undefined) return address;
    for (const [name, what] of [
      ['stt_model', 'the speech to text model'],
      ['tts_model', 'the text to speech model'],
      ['tts_voice_name', 'the voice'],
    ] as const) {
      const value = answers[name];
      if (typeof value !== 'string' || value.trim() === '') return `Name ${what}.`;
    }
    return undefined;
  },
};

/** The local server binary: the pinned download, or the path of one the operator installed. */
export const SERVER_BINARY_STEP: WizardStep = {
  id: 'server_binary',
  title: 'Local voice server',
  help: [
    `The voice page runs a LiveKit server (livekit-server ${LIVEKIT_SERVER_PINS.version}) on this machine, on loopback only.`,
    'On Linux Cardea downloads the pinned release the first time the voice page starts and checks its SHA-256. LiveKit publishes no macOS release, so',
    'on macOS install livekit-server yourself and give its absolute path here.',
  ].join('\n'),
  fields: [
    { name: 'fetch_server', label: 'Download the pinned livekit-server', kind: 'boolean', required: false },
    { name: 'serverBinary', label: 'Path of an installed livekit-server', kind: 'text', required: false },
  ],
  check: (answers) => {
    const path = answers.serverBinary;
    if (typeof path === 'string' && path !== '') return isAbsolute(path) ? undefined : 'Give an absolute path.';
    return answers.fetch_server === true ? undefined : 'Download the pinned server, or give the path of one.';
  },
};

export interface LiveKitDescriptorOptions {
  phoneFor?(scope: Scope): PhoneRooms | undefined;
  platform?: string;
  arch?: string;
  pins?: CloudflaredPins;
  /** The receptionist's `serverBinary` setting, when the caller can read it. */
  serverBinaryFor?(scopeId: string): Promise<string | null | undefined>;
  /** The room service of the running local server; `create` needs it only when a session ends. */
  rooms?(): RoomControl | undefined;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Offline: the server binary is there (and, when pinned, matches its hash). The speech checks are `speechFindings`. */
async function doctorFindings(
  ctx: DoctorContext,
  opts: Required<Omit<LiveKitDescriptorOptions, 'rooms' | 'phoneFor'>>,
) {
  const findings: DoctorFinding[] = [];
  const id = LIVEKIT_RUNTIME_ID;
  const own = 'install livekit-server yourself and set CARDEA_LIVEKIT_SERVER to its absolute path';
  const configured = ctx.env('CARDEA_LIVEKIT_SERVER') || (await opts.serverBinaryFor(ctx.scopeId));
  if (typeof configured === 'string' && configured !== '') {
    findings.push(
      existsSync(configured) && executable(configured)
        ? { level: 'ok', message: `${id}: livekit-server is at ${configured}` }
        : {
            level: 'fail',
            message: `${id}: the livekit-server at ${configured} is missing or not executable`,
            fix: 'Install livekit-server there, or set CARDEA_LIVEKIT_SERVER to the absolute path of another one.',
          },
    );
  } else {
    const pin = opts.pins.assets[`${opts.platform}-${opts.arch}`];
    const target = binaryPath(dirname(dirname(ctx.dir)), opts.pins, opts.platform);
    if (pin === undefined) {
      findings.push({
        level: 'fail',
        message: `${id}: livekit-server ${opts.pins.version} has no pinned release for ${opts.platform}-${opts.arch}`,
        fix: `For voice in a browser, ${own}.`,
      });
    } else if (!existsSync(target)) {
      findings.push({
        level: 'note',
        message: `${id}: the pinned livekit-server ${opts.pins.version} is not installed yet; cardea talk --voice downloads it the first time`,
      });
    } else if (sha256(readFileSync(target)) !== pin.binarySha256) {
      findings.push({
        level: 'fail',
        message: `${id}: the installed livekit-server does not match its pinned SHA-256`,
        fix: `Run \`cardea talk ${ctx.scopeId} --voice\`, which downloads it again, or ${own}.`,
      });
    } else {
      findings.push({
        level: 'ok',
        message: `${id}: livekit-server ${opts.pins.version} is installed and matches its pin`,
      });
    }
  }
  return findings;
}

/** What the speech checks need: the receptionist, its stored settings and whether a key is set. */
export interface SpeechDoctorInput {
  scopeId: string;
  settings: unknown;
  hasSecret(name: string): Promise<boolean>;
  /** Only to reach a speech server of your own; `fetch` by default. */
  fetch?: Fetch;
}

/**
 * Who receives the audio, and that it can: the OpenAI key for OpenAI, or for a speech server of your own
 * that it answers at its address. An unreachable server is a `fail`; nothing falls back to OpenAI.
 */
export async function speechFindings(input: SpeechDoctorInput): Promise<DoctorFinding[]> {
  const id = LIVEKIT_RUNTIME_ID;
  const parsed = LiveKitSettingsSchema.safeParse(input.settings ?? {});
  if (!parsed.success)
    return [
      {
        level: 'fail',
        message: `${id}: the speech settings cannot be used`,
        fix: `Run \`cardea settings wizard ${input.scopeId} voice_runtime\` and choose the speech provider again.`,
      },
    ];
  const settings = parsed.data;
  const server = settings.speechServer?.baseUrl;
  const findings: DoctorFinding[] = [
    { level: 'note', message: `${id}: ${audioReceiver({ provider: settings.stt.provider, baseUrl: server })}` },
  ];
  if (settings.stt.provider === LOCAL_SPEECH && server !== undefined) {
    findings.push(
      (await speechServerReachable(server, input.fetch))
        ? { level: 'ok', message: `${id}: the speech server at ${speechHost(server)} answers` }
        : {
            level: 'fail',
            message: `${id}: ${unreachableSpeech(server)}`,
            fix: `Start the speech server, or run \`cardea settings wizard ${input.scopeId} voice_runtime\` to change its address.`,
          },
    );
    return findings;
  }
  findings.push(
    (await input.hasSecret(SPEECH_KEY_SECRET))
      ? { level: 'ok', message: `${id}: the speech key is set` }
      : {
          level: 'fail',
          message: `${id}: no speech key (${SPEECH_KEY_SECRET}) is set`,
          fix: `Run \`cardea settings wizard ${input.scopeId} voice_runtime\` and enter an OpenAI API key for speech, or copy the model key.`,
        },
  );
  return findings;
}

const noRooms: RoomControl = {
  async deleteRoom() {
    throw new Error('the local voice server is not running');
  },
};

export function livekitRuntimeDescriptor(opts: LiveKitDescriptorOptions = {}): AdapterDescriptor<'voice_runtime'> {
  const resolved = {
    platform: opts.platform ?? process.platform,
    arch: opts.arch ?? process.arch,
    pins: opts.pins ?? LIVEKIT_SERVER_PINS,
    serverBinaryFor: opts.serverBinaryFor ?? (async () => undefined),
  };
  return {
    descriptorVersion: 1,
    id: LIVEKIT_RUNTIME_ID,
    capability: 'voice_runtime',
    title: 'LiveKit voice (local)',
    summary:
      'A local LiveKit server handles browser voice and Plivo calls. The speech provider hears the caller. Transcript only. Browser forwards are simulated.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: LiveKitSettingsSchema,
    secrets: [
      {
        name: SPEECH_KEY_SECRET,
        // Needed only with OpenAI as the speech provider; `speechFindings` fails without it there.
        purpose: 'OpenAI API key for speech to text and text to speech for browser voice and Plivo calls',
        required: false,
        receptionistOnly: true,
      },
      {
        name: SPEECH_SERVER_KEY_SECRET,
        purpose: 'Key of your own speech server, when it asks for one',
        required: false,
        receptionistOnly: true,
      },
    ],
    guide: { ...openaiKeyGuide(SPEECH_KEY_SECRET), step: SPEECH_KEY_STEP.id },
    wizardSteps: [SPEECH_PROVIDER_STEP, SPEECH_VOICE_STEP, SPEECH_KEY_STEP, SPEECH_SERVER_STEP, SERVER_BINARY_STEP],
    doctor: (ctx) => doctorFindings(ctx, resolved),
    async create(scope: Scope, settings: unknown) {
      LiveKitSettingsSchema.parse(settings ?? {});
      const hub = opts.phoneFor?.(scope);
      if (hub)
        return liveKitPhone(hub, {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
        });
      return createLiveKitRuntime({
        rooms: { deleteRoom: (room) => (opts.rooms?.() ?? noRooms).deleteRoom(room) },
        timers: {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
        },
      });
    },
  };
}
