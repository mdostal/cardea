// The LiveKit voice runtime's descriptor (s1-livekit-runtime): strict
// settings, one receptionist-only key, the wizard steps for the speech
// provider and the local server binary, and an offline doctor.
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
import { openaiKeyGuide } from '../../provider-guides.js';
import { liveKitPhone, type PhoneRooms } from './phone.js';
import { LIVEKIT_SERVER_PINS } from './pins.js';
import { createLiveKitRuntime, LIVEKIT_RUNTIME_ID, type RoomControl } from './runtime.js';

/** The speech provider's key; the same name the OpenAI plugin reads. */
export const SPEECH_KEY_SECRET = 'OPENAI_API_KEY';

/** The speech providers this build offers. OpenAI first: one key for the model and the voice. */
export const SPEECH_PROVIDERS = ['openai'] as const;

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
export const LiveKitSettingsSchema = z.strictObject({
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
});
export type LiveKitSettings = z.infer<typeof LiveKitSettingsSchema>;

/** The wizard's speech provider choice; it also states the limits of the local voice path. */
export const SPEECH_PROVIDER_STEP: WizardStep = {
  id: 'speech_provider',
  title: 'Speech provider',
  help: [
    'The speech provider transcribes browser voice and Plivo callers and speaks the replies.',
    'OpenAI receives the audio. The receptionist keeps a transcript and no audio recording.',
    'The browser page simulates forwards. On Plivo, a forward dials the configured number.',
  ].join('\n'),
  fields: [
    { name: 'stt_provider', label: 'Speech provider', kind: 'choice', required: true, choices: [...SPEECH_PROVIDERS] },
    { name: 'tts_voice', label: 'Voice', kind: 'choice', required: false, choices: OPENAI_VOICES },
  ],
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

/** Offline: the server binary is there (and, when pinned, matches its hash) and the speech key is set. */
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
    const target = binaryPath(dirname(dirname(ctx.dir)), opts.pins);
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
  findings.push(
    (await ctx.hasSecret(SPEECH_KEY_SECRET))
      ? { level: 'ok', message: `${id}: the speech key is set` }
      : {
          level: 'fail',
          message: `${id}: no speech key (${SPEECH_KEY_SECRET}) is set`,
          fix: `Run \`cardea settings wizard ${ctx.scopeId} voice_runtime\` and enter an OpenAI API key for speech, or copy the model key.`,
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
        purpose: 'OpenAI API key for speech to text and text to speech for browser voice and Plivo calls',
        required: true,
        receptionistOnly: true,
      },
    ],
    guide: { ...openaiKeyGuide(SPEECH_KEY_SECRET), step: SPEECH_KEY_STEP.id },
    wizardSteps: [SPEECH_PROVIDER_STEP, SPEECH_KEY_STEP, SERVER_BINARY_STEP],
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
