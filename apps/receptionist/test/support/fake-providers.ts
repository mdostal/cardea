// One install over fake providers (s1-wizard-e2e): the real program, operations, wizard, settings,
// composition root and listeners, with the wire of every provider replaced. The carrier's numbers
// API is the fake Twilio HTTP client, the public address is a fake tunnel that hands out the fake
// carrier's address, the model is a scripted one behind the real `llm.openai` descriptor, and the
// carrier itself is the fake carrier over loopback. No test here reaches a network.
//
// Every number is fictional and every credential is a sentinel a scan can look for.

import { mkdirSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type {
  AdapterDescriptor,
  LlmAdapter,
  LlmRequest,
  LlmResponse,
  Registry,
  TurnDecision,
} from '@cardea/conversation';
import { vi } from 'vitest';
import { CALENDAR_CALDAV_ID, calendarCaldavDescriptor } from '../../src/adapters/calendar/caldav/index.js';
import { CALENDAR_GOOGLE_ID, calendarGoogleDescriptor } from '../../src/adapters/calendar/google/index.js';
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';
import { CALENDAR_ICS_FEED_ID, calendarIcsFeedDescriptor } from '../../src/adapters/calendar/ics-feed/index.js';
import { ADAPTERS, openaiLlm } from '../../src/adapters/index.js';
import { NUMBERS_TWILIO_ID, numbersTwilioDescriptor } from '../../src/adapters/numbers/twilio/descriptor.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { createProgram } from '../../src/cli/program.js';
import { type CliSeams, cliOpenTalk, cliStartService, cliWiring } from '../../src/cli/services.js';
import type { StartedService, StartServiceOptions, TalkVoiceSeam } from '../../src/core/main.js';
import type { MemoryProbe } from '../../src/core/seat-memory.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createLogger } from '../../src/log/logger.js';
import type { JoinerKinds } from '../../src/meetings/joiners.js';
import type { MeetingRunnerClock } from '../../src/meetings/runner.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { type PhoneStartHookDeps, phoneStartHook } from '../../src/phone/start-hook.js';
import { CARDEA_PING_BODY } from '../../src/tunnel/check.js';
import { TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from './fake-carrier.js';
import { fakeProvider } from './fake-tunnel-seams.js';
import { createFakeTwilioHttp, type FakeTwilioHttp, type FakeTwilioOptions, SENTINEL_SID } from './fake-twilio-http.js';
import { freePort } from './free-port.js';
import { testHomeRoot } from './test-home.js';

/** The model key sentinel; it must appear in the secrets file and nowhere else. */
export const MODEL_KEY = 'SENTINEL-MODEL-KEY-0000000000000000';
/** The speech key sentinel of the browser voice page; it must appear in the secrets file and nowhere else. */
export const SPEECH_KEY = 'SENTINEL-SPEECH-KEY-000000000000000';
/** The carrier token: the one the fake carrier signs with, so a signed call is accepted. */
export const CARRIER_TOKEN = TEST_AUTH_TOKEN;
export const CARRIER_SID = SENTINEL_SID;
/** Where a fit caller is forwarded: the fictional UK drama range. */
export const FORWARD_NUMBER = '+442079460123';
export const FORWARD_LABEL = 'Studio desk';
export const FIT_CRITERIA = 'Has a project starting within three months';
export const SLUG = 'studio';

export interface CliRun {
  out: string;
  err: string;
  exitCode: number;
}

export interface FakeInstall {
  home: HomePath;
  /** Where the answers file and the key files are written; outside the home. */
  scratch: string;
  twilio: FakeTwilioHttp;
  tunnel: ReturnType<typeof fakeProvider>;
  seams: CliSeams;
  services: OperationServices;
  /** The adapter registry the install's services were built over. */
  registry: Registry;
  /** The decisions the scripted model gives the next conversation, or another fake model in its place. */
  script(model: readonly TurnDecision[] | LlmAdapter): void;
  /** Everything the scripted model was sent, oldest first. */
  asked: LlmRequest<unknown>[];
  /** Runs `cardea <argv>` on this install. `confirm` and `collect` play a person at the terminal; `confirm` may also see what is asked. */
  run(
    argv: string[],
    opts?: { confirm?: boolean | ((message: string) => Promise<boolean>); collect?: CliRuntime['collect'] } & Partial<
      Pick<CliRuntime, 'ask' | 'askSecret' | 'isTerminal'>
    >,
  ): Promise<CliRun>;
  /** Everything the runs printed and logged so far. */
  printed(): string;
  /** What was logged of it. */
  logged(): string;
  /** Opens the stored receptionist as `cardea talk` does, for a conversation a test types itself. */
  openTalk: ReturnType<typeof cliOpenTalk>;
  /** The services `cardea start` started, oldest first. */
  started: StartedService[];
  /** Every connection this install tried to open to anything but this machine; always empty. */
  outbound: string[];
  /** Writes the answers file of the full setup and returns its path. */
  answersFile(overrides?: Record<string, string | boolean | undefined>): string;
  close(): Promise<void>;
}

/** The answers that leave the phone out of `fullAnswers`. */
export const NO_PHONE: Readonly<Record<string, false | undefined>> = Object.freeze({
  'reach.phone': false,
  'numbers.twilio.ACCOUNT_SID_FILE': undefined,
  'numbers.twilio.AUTH_TOKEN_FILE': undefined,
  'numbers.twilio.number_choice': undefined,
  'numbers.twilio.country': undefined,
  'numbers.twilio.area_code': undefined,
  'channel.phone-twilio.same_account_as_number': undefined,
  'phone.buy': undefined,
  'public_address.provider': undefined,
});

/** The answers of the full setup: a model, screening, a forward target, recording, a phone number. */
export function fullAnswers(scratch: string): Record<string, string | boolean> {
  const secret = (name: string, value: string): string => {
    const file = join(scratch, name);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    return file;
  };
  return {
    slug: SLUG,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'adapters.llm': 'llm.openai',
    'llm.openai.model': 'gpt-5.4-mini',
    'llm.openai.API_KEY_FILE': secret('model.key', MODEL_KEY),
    'screening.fit_criteria': FIT_CRITERIA,
    'forward.number': FORWARD_NUMBER,
    'forward.label': FORWARD_LABEL,
    'recording.audio_default': true,
    'reach.browser_voice': true,
    'voice_runtime.livekit.stt_provider': 'openai',
    'voice_runtime.livekit.tts_voice': 'alloy',
    'voice_runtime.livekit.OPENAI_API_KEY_FILE': secret('speech.key', SPEECH_KEY),
    'voice_runtime.livekit.fetch_server': true,
    'reach.phone': true,
    'numbers.twilio.ACCOUNT_SID_FILE': secret('carrier.sid', CARRIER_SID),
    'numbers.twilio.AUTH_TOKEN_FILE': secret('carrier.token', CARRIER_TOKEN),
    'numbers.twilio.number_choice': 'search_and_buy',
    'numbers.twilio.country': 'US',
    'numbers.twilio.area_code': '415',
    'channel.phone-twilio.same_account_as_number': true,
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
  };
}

function answersText(answers: Record<string, string | boolean | undefined>): string {
  return `${Object.entries(answers)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`)
    .join('\n')}\n`;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

/**
 * Refuses every socket to anything but this machine while an install is open, and records the
 * attempt: a provider call that slipped past its fake fails here instead of reaching the network.
 */
function guardNetwork(outbound: string[], localNames: readonly string[] = []): () => void {
  const real = Socket.prototype.connect;
  Socket.prototype.connect = function guarded(this: Socket, ...args: unknown[]) {
    const first = args[0];
    const host =
      typeof first === 'object' && first !== null
        ? ((first as { host?: string; path?: string }).host ??
          ((first as { path?: string }).path ? 'localhost' : undefined))
        : typeof args[1] === 'string'
          ? args[1]
          : undefined;
    if (host !== undefined && !LOOPBACK.has(host) && !localNames.includes(host)) {
      outbound.push(host);
      throw new Error(`a test tried to reach ${host}; every provider is a fake here`);
    }
    return (real as (...a: unknown[]) => Socket).apply(this, args);
  } as typeof Socket.prototype.connect;
  return () => {
    Socket.prototype.connect = real;
  };
}

export interface FakeInstallOptions {
  twilio?: FakeTwilioOptions;
  env?: NodeJS.ProcessEnv;
  /** `false`: the service is not asked for a public listener. */
  publicListener?: false;
  /** Gives the model a `warm`, as a model server on this machine has one. */
  warm?(signal: AbortSignal): Promise<void>;
  /** More adapters in the registry (the channels tests' text channels); one with a shipped id takes its place. */
  adapters?: readonly AdapterDescriptor<string>[];
  /** Which of them join meetings. */
  joinerKinds?: JoinerKinds;
  /** The clock the service's meetings run on. */
  meetingsClock?: MeetingRunnerClock;
  /** The memory of the machine the service's meetings are joined on. */
  memory?: MemoryProbe;
  /** How often the service looks for a change of its text channels; two seconds when not given. */
  channelsPollMs?: number;
  /** How the calendar adapters reach their fake servers. */
  calendarFetch?: FetchLike;
  /** How the running service's web pushes reach a fake push service. */
  pushFetch?: typeof fetch;
  /** How keys typed at setup or in the browser are checked with their provider. */
  keyCheckFetch?: typeof fetch;
  /** How the phone agent adapters reach their fake provider (PANT-3646). */
  phoneAgentFetch?: typeof fetch;
  /** How the call screen's default lookup reads a homepage: the fake fetcher (s24-rehearsal). */
  lookupGet?: CliSeams['lookupGet'];
  /** The Talk page's voice legs, as if the receptionists' local voice ran (PANT-3415). */
  talkVoice?: TalkVoiceSeam;
  /** The listener and the voice of the Talk page's conversations on a Google key (PANT-3420). */
  talkGoogle?: StartServiceOptions['talkGoogle'];
  /** Drives the check that keeps the phone line up (PANT-3652). */
  lineKeeper?: PhoneStartHookDeps['keeper'];
  /** The operator listener's port, in place of any free one (a proxy in front of it needs to know it). */
  operatorPort?: number;
  /** Host names the test resolves to this machine itself; connections to them are not outbound. */
  localNames?: readonly string[];
}

export function fakeInstall(opts: FakeInstallOptions = {}): FakeInstall {
  // First, so a missing root throws before anything is installed or written (PANT-3004).
  const root = testHomeRoot();
  const outbound: string[] = [];
  const unguard = guardNetwork(outbound, opts.localNames);
  const home = join(root, 'instance') as HomePath;
  const scratch = join(root, 'operator-files');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const twilio = createFakeTwilioHttp(opts.twilio);
  const tunnel = fakeProvider('cloudflared', [TEST_PUBLIC_URL, TEST_PUBLIC_URL]);

  // The real descriptor (its steps, settings and key) with a scripted model behind it.
  let current: LlmAdapter = scriptedLlm([]);
  const asked: LlmRequest<unknown>[] = [];
  const model: LlmAdapter = {
    id: 'llm.openai',
    generate: <T>(request: LlmRequest<T>): Promise<LlmResponse<T>> => {
      asked.push(request as LlmRequest<unknown>);
      return current.generate(request);
    },
    ...(opts.warm === undefined ? {} : { warm: opts.warm }),
  };
  const adapters: AdapterDescriptor<string>[] = ADAPTERS.map((adapter) => {
    if (adapter.id === NUMBERS_TWILIO_ID) return numbersTwilioDescriptor({ httpClient: twilio });
    if (adapter.id === CALENDAR_ICS_FEED_ID && opts.calendarFetch !== undefined) {
      return calendarIcsFeedDescriptor({ fetchImpl: opts.calendarFetch });
    }
    if (adapter.id === CALENDAR_CALDAV_ID && opts.calendarFetch !== undefined) {
      return calendarCaldavDescriptor({ fetchImpl: opts.calendarFetch });
    }
    if (adapter.id === CALENDAR_GOOGLE_ID && opts.calendarFetch !== undefined) {
      return calendarGoogleDescriptor({ fetchImpl: opts.calendarFetch });
    }
    if (adapter.id === openaiLlm.id) return { ...openaiLlm, create: async () => model };
    return adapter;
  });
  for (const adapter of opts.adapters ?? []) {
    const at = adapters.findIndex(({ id }) => id === adapter.id);
    if (at === -1) adapters.push(adapter);
    else adapters[at] = adapter;
  }

  const logged: string[] = [];
  const destination = new PassThrough();
  destination.on('data', (chunk) => logged.push(String(chunk)));
  const seams: CliSeams = {
    adapters,
    ...(opts.joinerKinds === undefined ? {} : { joinerKinds: opts.joinerKinds }),
    ...(opts.meetingsClock === undefined ? {} : { meetingsClock: opts.meetingsClock }),
    ...(opts.memory === undefined ? {} : { memory: opts.memory }),
    ...(opts.channelsPollMs === undefined ? {} : { channelsPollMs: opts.channelsPollMs }),
    ...(opts.pushFetch === undefined ? {} : { pushFetch: opts.pushFetch }),
    ...(opts.keyCheckFetch === undefined ? {} : { keyCheckFetch: opts.keyCheckFetch }),
    ...(opts.phoneAgentFetch === undefined ? {} : { phoneAgentFetch: opts.phoneAgentFetch }),
    ...(opts.lookupGet === undefined ? {} : { lookupGet: opts.lookupGet }),
    // A public address of a test answers with the ping of this Cardea.
    addressFetch: async () => ({
      status: 200,
      text: async () => CARDEA_PING_BODY,
      arrayBuffer: async () => new TextEncoder().encode(CARDEA_PING_BODY).buffer as ArrayBuffer,
    }),
    ...(opts.talkVoice === undefined ? {} : { talkVoice: opts.talkVoice }),
    ...(opts.talkGoogle === undefined ? {} : { talkGoogle: opts.talkGoogle }),
    hooks: [
      phoneStartHook({
        cloudflared: async () => tunnel.provider,
        // The check of the public address runs only when a test asks for it, and never reaches the network.
        keeper: { later: () => () => undefined, answers: async () => true, ...opts.lineKeeper },
      }),
    ],
    listen: {
      operator: { host: '127.0.0.1', port: opts.operatorPort ?? 0 },
      ...(opts.publicListener === false ? {} : { public: { host: '127.0.0.1', port: 0 } }),
    },
    logger: createLogger({ destination }),
  };
  const env: NodeJS.ProcessEnv = { ...opts.env, CARDEA_HOME: home, CARDEA_TEST: '1' };
  const { services, registry } = cliWiring(env, seams);
  const start = cliStartService(env, seams);
  const started: StartedService[] = [];
  const printed: string[] = [];

  return {
    home,
    scratch,
    twilio,
    tunnel,
    seams,
    services,
    registry,
    started,
    openTalk: cliOpenTalk(env, seams),
    outbound,
    asked,
    script(model) {
      current = 'generate' in model ? model : scriptedLlm(model);
    },
    printed: () => [...printed, ...logged].join(''),
    logged: () => logged.join(''),
    answersFile(overrides = {}) {
      const file = join(scratch, 'answers.yaml');
      writeFileSync(file, answersText({ ...fullAnswers(scratch), ...overrides }), { mode: 0o600 });
      return file;
    },
    async run(argv, runOpts = {}) {
      // `doctor` checks the operator port: one chosen here, never the default a real Cardea may hold.
      if (opts.env?.CARDEA_PORT === undefined) {
        while (env.CARDEA_PORT === undefined || env.CARDEA_PORT === env.CARDEA_PUBLIC_PORT) {
          env.CARDEA_PORT = String(await freePort());
        }
      }
      const out: string[] = [];
      const err: string[] = [];
      let exitCode = 0;
      const runtime: CliRuntime = {
        registry: operations,
        services,
        env,
        openTalk: cliOpenTalk(env, seams),
        startService: async (at) => {
          const service = await start(at);
          started.push(service);
          return service;
        },
        ...(runOpts.confirm === undefined
          ? {}
          : {
              confirm: typeof runOpts.confirm === 'function' ? runOpts.confirm : async () => runOpts.confirm === true,
            }),
        ...(runOpts.collect === undefined ? {} : { collect: runOpts.collect }),
        ...(runOpts.ask === undefined ? {} : { ask: runOpts.ask }),
        ...(runOpts.askSecret === undefined ? {} : { askSecret: runOpts.askSecret }),
        ...(runOpts.isTerminal === undefined ? {} : { isTerminal: runOpts.isTerminal }),
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        setExitCode: (code) => {
          exitCode = code;
        },
      };
      // Anything written past the runtime (a stray console call) is captured too.
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        out.push(String(chunk));
        return true;
      });
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        err.push(String(chunk));
        return true;
      });
      try {
        await createProgram(runtime).parseAsync(argv, { from: 'user' });
      } finally {
        stdout.mockRestore();
        stderr.mockRestore();
      }
      printed.push(...out, ...err);
      return { out: out.join(''), err: err.join(''), exitCode };
    },
    async close() {
      try {
        for (const service of started.splice(0).reverse()) await service.close();
      } finally {
        unguard();
      }
      if (outbound.length > 0) throw new Error(`the install tried to reach: ${outbound.join(', ')}`);
    },
  };
}
