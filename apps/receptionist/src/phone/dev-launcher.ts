// The development phone launcher behind the hidden `cardea dev-phone` (s1-phone-twilio, plan risk 1).
// It serves the phone channel's own `routeHandlers` through the real public mount on a small local
// listener, so a first live call does not wait for the settings model and the wizard. It is a
// development aid, listed in operations/exclusions.ts, and goes away (or stays hidden) when
// s1-wizard-e2e merges.
//
// What it reads, and from where:
//   --config <file>                 the screening config (the file `cardea talk --config` takes), or
//                                   `{ "screening": {...}, "phone": {...}, "speech": {...} }`
//   --public-url <https-url>        the address the carrier reaches this listener at (a tunnel's)
//   CARDEA_DEV_PHONE_AUTH_TOKEN     the carrier account's auth token, to check signatures. Never a flag.
//   CARDEA_DEV_PHONE_ACCOUNT_SID    the carrier account's id; needed only with `"recordAudio": true`, to
//                                   start and stop the carrier's call recording (s1-recording-minimum)
//   CARDEA_TALK_PROVIDER / _MODEL / _API_KEY / _BASE_URL   the model, as `cardea talk` reads it
//   CARDEA_PUBLIC_PORT / CARDEA_PUBLIC_HOST                where to listen; default 127.0.0.1:8753
//
// Trust rules are the channel's own: every request is signature-checked, the dial target comes from
// the config file only, and nothing here prints the token, a caller's number or a target's number.
// It stands in for the settings model through `PhoneSettingsPort` and nothing else: no registry, no
// resolver, no store. The route id and the contact salt are derived from the auth token, so the
// webhook address is the same on every start and contact ids are stable without being guessable.
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { type Clock, type ConversationLimits, firstNumberLimits, type LlmAdapter, Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  createPhoneTwilioChannel,
  PHONE_TWILIO_ID,
  type PhoneTwilioChannel,
} from '../adapters/channel/phone-twilio/adapter.js';
import { PHONE_TWILIO_ROUTES } from '../adapters/channel/phone-twilio/descriptor.js';
import { PHONE_ROUTES } from '../adapters/channel/phone-twilio/handlers.js';
import { PhoneTwilioSettingsSchema } from '../adapters/channel/phone-twilio/settings.js';
import type { TwilioHttpClient } from '../adapters/numbers/twilio/client.js';
import { CarrierSpeechSettingsSchema } from '../adapters/voice-runtime/carrier-speech/descriptor.js';
import { createCarrierSpeechRuntime } from '../adapters/voice-runtime/carrier-speech/runtime.js';
import type { RelayTimers } from '../adapters/voice-runtime/carrier-speech/session.js';
import { printingOutcomeSink } from '../channels/console/render.js';
import { createConversationHost } from '../channels/host.js';
import type { OutcomeSink } from '../contracts/index.js';
import { mountedPublicServer } from '../core/main.js';
import { publicRoutePath } from '../public/route-grammar.js';
import { encodeRouteId } from '../public/route-id.js';
import { createRecordingControl, createRecordingSessions } from '../recording/control.js';
import { createHostRecording } from '../recording/host.js';
import { createTwilioRecorder } from '../recording/twilio-recorder.js';
import { createSafetyFactories } from '../safety/factories.js';
import { parseScreeningConfig, type ScreeningSetup } from '../screening/index.js';
import { phoneWiring } from './wiring.js';

/** The environment variable that holds the carrier account's auth token for the launcher. */
export const DEV_PHONE_TOKEN_ENV = 'CARDEA_DEV_PHONE_AUTH_TOKEN';
/** The environment variable that holds the carrier account's id, needed only to record audio. */
export const DEV_PHONE_ACCOUNT_ENV = 'CARDEA_DEV_PHONE_ACCOUNT_SID';
export const DEV_PHONE_DEFAULT_PORT = 8753;
const LOOPBACK = '127.0.0.1';

/** A launcher failure whose message names the fix. */
export class DevPhoneError extends Error {
  override readonly name = 'DevPhoneError';
}

const SpeechSchema = CarrierSpeechSettingsSchema.extend({
  /** A BCP 47 tag for the carrier's speech in both directions, like en-GB. */
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'language must be a tag like en-US')
    .optional(),
});

const LauncherConfigSchema = z.strictObject({
  screening: z.unknown(),
  phone: PhoneTwilioSettingsSchema.default(() => PhoneTwilioSettingsSchema.parse({})),
  speech: SpeechSchema.default(() => SpeechSchema.parse({})),
  /**
   * Whether the carrier records each call's audio. The launcher has no stored settings, so this
   * stands in for the receptionist's recording default; off unless the file says otherwise.
   */
  recordAudio: z.boolean().default(false),
});

export interface DevPhoneConfig {
  screening: ScreeningSetup;
  phone: z.infer<typeof PhoneTwilioSettingsSchema>;
  speech: z.infer<typeof SpeechSchema>;
  recordAudio: boolean;
}

/** Parses the launcher's config: the wrapped form, or a bare screening config with every phone default. */
export function parseDevPhoneConfig(input: unknown): DevPhoneConfig {
  const wrapped = typeof input === 'object' && input !== null && !Array.isArray(input) && 'screening' in input;
  const parsed = LauncherConfigSchema.safeParse(wrapped ? input : { screening: input });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DevPhoneError(`${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`);
  }
  return {
    screening: parseScreeningConfig(parsed.data.screening),
    phone: parsed.data.phone,
    speech: parsed.data.speech,
    recordAudio: parsed.data.recordAudio,
  };
}

/** The public address as the carrier is given it: https, a host, no path, query or fragment. */
export function parsePublicUrl(value: string | undefined): string {
  const fix = 'pass --public-url <https-url> with the https address of your tunnel, like https://calls.example.com';
  if (value === undefined || value === '') throw new DevPhoneError(`cardea dev-phone needs a public address: ${fix}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DevPhoneError(`--public-url is not an address: ${fix}`);
  }
  if (url.protocol !== 'https:') throw new DevPhoneError(`--public-url must start with https://: ${fix}`);
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
    throw new DevPhoneError(`--public-url must be only a scheme and a host: ${fix}`);
  }
  return url.origin;
}

function listenAddress(env: Readonly<Record<string, string | undefined>>): { host: string; port: number } {
  const raw = env.CARDEA_PUBLIC_PORT;
  let port = DEV_PHONE_DEFAULT_PORT;
  if (raw !== undefined && raw !== '') {
    port = Number(raw);
    if (!/^\d{1,5}$/.test(raw) || port < 1 || port > 65535) {
      throw new DevPhoneError('CARDEA_PUBLIC_PORT must be a whole number from 1 to 65535');
    }
  }
  return { host: env.CARDEA_PUBLIC_HOST || LOOPBACK, port };
}

const derive = (token: string, purpose: string): Buffer =>
  createHmac('sha256', token).update(`cardea-dev-phone:${purpose}`, 'utf8').digest();

export interface DevPhoneOptions {
  /** The config file's path. */
  config?: string;
  publicUrl?: string;
}

export interface DevPhoneIo {
  env: Readonly<Record<string, string | undefined>>;
  write(line: string): void;
  /** The model the conversations use, and the strings no reply may carry (its key, its name). */
  model(): { llm: LlmAdapter; secrets: readonly string[]; names: readonly string[] };
  /** Test seams. */
  listen?: { host: string; port: number };
  clock?: Clock;
  timers?: RelayTimers;
  limits?: ConversationLimits;
  /** Also receives every outcome; the launcher prints each one either way. */
  outcomeSink?: OutcomeSink;
  /** Test seam: the HTTP client the carrier recording requests go through. */
  recorderHttp?: TwilioHttpClient;
}

export interface DevPhone {
  /** The local address the listener is bound to. */
  readonly localUrl: string;
  /** The address to set as the number's voice webhook (HTTP POST). */
  readonly voiceWebhookUrl: string;
  readonly routeId: string;
  readonly channel: PhoneTwilioChannel;
  /** Hangs up every call, closes the listener and resolves when both are done. */
  close(): Promise<void>;
}

const realTimers: RelayTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export async function startDevPhone(opts: DevPhoneOptions, io: DevPhoneIo): Promise<DevPhone> {
  const publicUrl = parsePublicUrl(opts.publicUrl);
  if (opts.config === undefined || opts.config === '') {
    throw new DevPhoneError(
      'cardea dev-phone needs the screening settings: pass --config <file> with a JSON screening config (see docs/phone.md)',
    );
  }
  let config: DevPhoneConfig;
  try {
    config = parseDevPhoneConfig(JSON.parse(await readFile(opts.config, 'utf8')));
  } catch (error) {
    throw new DevPhoneError(`cardea dev-phone cannot read --config ${opts.config}: ${(error as Error).message}`);
  }
  const token = io.env[DEV_PHONE_TOKEN_ENV];
  if (token === undefined || token === '') {
    throw new DevPhoneError(
      `cardea dev-phone checks every call with your carrier account's auth token: set ${DEV_PHONE_TOKEN_ENV} in the environment (it is never a flag)`,
    );
  }
  const accountSid = io.env[DEV_PHONE_ACCOUNT_ENV];
  if (config.recordAudio && (accountSid === undefined || accountSid === '')) {
    throw new DevPhoneError(
      `cardea dev-phone records audio through your carrier account: set ${DEV_PHONE_ACCOUNT_ENV} in the environment, or take "recordAudio" out of the config`,
    );
  }
  const model = io.model();
  const listen = io.listen ?? listenAddress(io.env);

  const clock = io.clock ?? { now: () => Date.now() };
  const timers = io.timers ?? realTimers;
  const limits = io.limits ?? firstNumberLimits;
  const routeId = encodeRouteId(derive(token, 'route-id').subarray(0, 16));
  const salt = derive(token, 'contact-salt').toString('hex');

  const runtime = createCarrierSpeechRuntime({ clock, timers, interruptible: config.speech.interruptible });
  const safety = createSafetyFactories({
    limits,
    clock,
    secrets: () => [token, ...(accountSid ? [accountSid] : []), ...model.secrets],
    internalNames: () => [...model.names],
  });
  const labels = new Map(config.screening.forwardTargets.map((target) => [target.id, target.label]));
  const printer = printingOutcomeSink(io.write, (id) => labels.get(id), safety.withholds(config.screening));
  // Recording: the config file stands in for the stored default. A caller's "stop recording" is
  // honoured either way; nothing a caller says starts one. The launcher keeps no call record.
  const warn = (error: unknown, msg: string): void =>
    io.write(`warning: ${msg}${error instanceof Error ? ` (${error.message})` : ''}`);
  const recordingSessions = createRecordingSessions({ warn });
  const recording = createHostRecording({
    receptionist: 'dev-phone',
    policy: async () => ({ audioDefault: config.recordAudio, announce: true, perCallOverride: true }),
    channelId: PHONE_TWILIO_ID,
    runtimeAudioRecording: runtime.capabilities.audioRecording,
    sessions: recordingSessions,
    callerStop: createRecordingControl({
      sessions: recordingSessions,
      reason: 'caller_request',
      onChange: () => io.write("Recording stopped at the caller's request."),
    }),
    ...(config.recordAudio && accountSid
      ? {
          recorder: createTwilioRecorder({
            credentials: async () => ({ accountSid: Secret.of(accountSid), authToken: Secret.of(token) }),
            ...(io.recorderHttp ? { httpClient: io.recorderHttp } : {}),
          }),
        }
      : {}),
    warn,
  });
  let nextId = 0;
  const host = createConversationHost({
    recording,
    loadConfig: async () => config.screening,
    llm: async () => model.llm,
    summaryLlm: async () => model.llm,
    clock,
    newId: () => `phone-${clock.now().toString(36)}-${(++nextId).toString(36)}`,
    outcomeSink: {
      async record(entry) {
        await printer.record(entry);
        await io.outcomeSink?.record(entry);
      },
    },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits,
  });

  const channel = createPhoneTwilioChannel({
    settings: config.phone,
    authToken: async () => token,
    ...phoneWiring({
      // The stand-in for the settings model: three reads over the file and the environment.
      settings: {
        publicBaseUrl: async () => publicUrl,
        contactSalt: async () => salt,
        screening: async () => config.screening,
      },
      runtime,
      recording,
      greet: config.speech.greetingMode === 'welcome',
      interruptible: config.speech.interruptible,
      ...(config.speech.language === undefined ? {} : { language: config.speech.language }),
      clock,
      timers,
      log: { warn: (fields, msg) => io.write(`warning: ${msg}${fields.err ? ` (${String(fields.err)})` : ''}`) },
    }),
  });
  const stopRunning = new AbortController();
  const running = channel.run(host, stopRunning.signal);

  // The same mount `cardea start` uses, over one binding held in memory.
  const app = mountedPublicServer({
    adapters: [{ adapterId: PHONE_TWILIO_ID, capability: 'channel', routes: PHONE_TWILIO_ROUTES }],
    resolveBinding: async (id) => (id === routeId ? { scopeId: 'dev-phone', adapterId: PHONE_TWILIO_ID } : undefined),
    resolve: async () => ({ ok: true, adapterId: PHONE_TWILIO_ID, instance: channel }),
    onFault: ({ stage }) => io.write(`warning: a public request failed (${stage})`),
  });
  try {
    await app.listen(listen);
  } catch (error) {
    stopRunning.abort();
    await running;
    const { code } = error as { code?: unknown };
    throw new DevPhoneError(
      code === 'EADDRINUSE'
        ? `cardea dev-phone could not listen: port ${listen.port} on ${listen.host} is in use; set CARDEA_PUBLIC_PORT to a free port`
        : `cardea dev-phone could not listen on ${listen.host}:${listen.port}: ${(error as Error).message}`,
    );
  }
  const { address, port, family } = app.server.address() as AddressInfo;
  const localUrl = `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
  const voiceWebhookUrl = `${publicUrl}${publicRoutePath('http', routeId, PHONE_ROUTES.voice)}`;

  let closing: Promise<void> | undefined;
  return {
    localUrl,
    voiceWebhookUrl,
    routeId,
    channel,
    close() {
      closing ??= (async () => {
        await channel.stop();
        stopRunning.abort();
        await app.close();
        await running;
        await runtime.dispose();
      })();
      return closing;
    },
  };
}

/** The lines the launcher prints once it listens. They hold no secret and no number. */
export function devPhoneBanner(phone: DevPhone, publicUrl: string): string[] {
  return [
    `Development phone listener on ${phone.localUrl} (point your tunnel for ${publicUrl} at it).`,
    'Set this as the voice webhook of your number in the carrier console ("A call comes in", HTTP POST):',
    `  ${phone.voiceWebhookUrl}`,
    'Cardea gives the carrier every other address itself (relay, handoff, whisper and dial result).',
    'Then call the number. Each call ends with one outcome line here. Ctrl-C stops the listener.',
  ];
}
