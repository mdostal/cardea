// `cardea talk <slug> --voice` (s1-livekit-runtime): talk to a receptionist by voice in a browser on
// this machine. It starts the local LiveKit server and agent worker, prints a one-time loopback link to
// the talk page and runs until Ctrl-C or until the server or the worker ends. Like `cardea talk` it is an
// interactive session, listed in operations/exclusions.ts.
//
// With an explicit development config only, the screening config and the model come from `--config <file>` and the CARDEA_TALK_* environment, as
// for a typed session. The speech key comes from OPENAI_API_KEY in the environment, never from a flag.
// The server binary is CARDEA_LIVEKIT_SERVER when set (an absolute path; LiveKit publishes no macOS
// release), otherwise the pinned livekit-server under the home, fetched on first use.
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { LlmAdapter } from '@cardea/conversation';
import { LiveKitSettingsSchema, SPEECH_KEY_SECRET } from '../../adapters/voice-runtime/livekit/descriptor.js';
import { startLocalVoice } from '../../adapters/voice-runtime/livekit/local.js';
import { LIVEKIT_SERVER_PINS } from '../../adapters/voice-runtime/livekit/pins.js';
import { printingOutcomeSink } from '../../channels/console/render.js';
import { createConversationHost } from '../../channels/host.js';
import type { VoiceReceptionist } from '../../channels/local/voice-start-hook.js';
import { consoleDevSalt } from '../../channels/scripted.js';
import type { CallOutcome, ScreeningConfig } from '../../contracts/index.js';
import { resolveVoicePorts } from '../../core/voice-ports.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { createSafetyFactories } from '../../safety/factories.js';
import { fileConfigSource } from '../../screening/index.js';
import { parseSlug, type Slug } from '../../store/slug.js';
import { openSystemStore } from '../../store/system-store.js';
import { ensureBinary } from '../../tunnel/binary.js';
import type { Fetcher } from '../../tunnel/check.js';
import type { CloudflaredPins } from '../../tunnel/pins.js';
import { checkIntake, intakeBanner, TALK_LIMITS, TalkError, talkModelFromEnv } from './talk.js';

export interface TalkVoiceOptions {
  slug?: string;
  config?: string;
  home?: string;
  /** Holds the setup interview of this name (S16-09). */
  intake?: string;
}

export interface TalkVoiceIo {
  env: NodeJS.ProcessEnv;
  write(line: string): void;
  /** Aborting it stops the voice session; the CLI aborts on SIGINT and SIGTERM. */
  signal: AbortSignal;
  llm?: LlmAdapter;
  openStored?(
    home: HomePath,
    slug: Slug,
    signal: AbortSignal,
  ): Promise<VoiceReceptionist & { port?: number; workerScript?: string; close(): Promise<void> }>;
  /** Overrides for tests. */
  serverBinary?: string;
  nodeBinary?: string;
  workerScript?: string;
  port?: number;
}

/** Where the server is fetched for and with what; a test names its own. */
export interface VoiceServerSeams {
  platform?: NodeJS.Platform;
  arch?: string;
  pins?: CloudflaredPins;
  fetcher?: Fetcher;
  signal?: AbortSignal;
  write?(line: string): void;
}

/**
 * The livekit-server to run: CARDEA_LIVEKIT_SERVER, or the pinned one under the home. The pinned one is
 * fetched the first time, and again when the installed file is not the pinned one; nothing is written
 * before its SHA-256 matches. With CARDEA_LIVEKIT_SERVER set nothing is ever fetched.
 */
export async function voiceServerBinary(
  env: NodeJS.ProcessEnv,
  home: string,
  seams: VoiceServerSeams = {},
): Promise<string> {
  const configured = env.CARDEA_LIVEKIT_SERVER;
  if (configured !== undefined && configured !== '') {
    if (!isAbsolute(configured)) throw new TalkError('CARDEA_LIVEKIT_SERVER must be an absolute path');
    if (!existsSync(configured)) throw new TalkError(`cardea talk --voice: no livekit-server at ${configured}`);
    return configured;
  }
  const { platform = process.platform, arch = process.arch, pins = LIVEKIT_SERVER_PINS, fetcher = fetch } = seams;
  const write = seams.write ?? (() => undefined);
  const installed = await ensureBinary({
    platform,
    arch,
    home,
    pins,
    fetcher: (url, init) => {
      write(`Downloading livekit-server ${pins.version}, the local voice server; this happens once.`);
      const { signal } = seams;
      return fetcher(url, { signal: signal === undefined ? init.signal : AbortSignal.any([init.signal, signal]) });
    },
  });
  if (installed.downloaded) write(`It matches its SHA-256 and is at ${installed.path}.`);
  return installed.path;
}

/** Runs the voice page until the signal aborts or the server or worker ends; returns every outcome. */
export async function runTalkVoice(opts: TalkVoiceOptions, io: TalkVoiceIo): Promise<CallOutcome[]> {
  if (opts.slug === undefined || opts.slug === '') {
    throw new TalkError('cardea talk --voice needs a receptionist slug: run `cardea talk <slug> --voice`');
  }
  const slug = parseSlug(opts.slug);
  if (!slug.ok) throw new TalkError(`cardea talk: ${slug.reason}`);
  if (opts.intake !== undefined) checkIntake(opts);
  const home = resolveHome({ flag: opts.home, env: io.env });
  if (opts.config === undefined && io.openStored) {
    const desk = await io.openStored(home, slug.slug, io.signal);
    const { intake } = opts;
    try {
      if (intake === undefined) return await serveVoice(desk, io);
      io.write(intakeBanner(slug.slug, intake));
      return await serveVoice({ ...desk, host: { begin: (init) => desk.host.begin({ ...init, intake }) } }, io);
    } finally {
      await desk.close();
    }
  }
  if (opts.config === undefined) {
    throw new TalkError(
      'cardea talk needs the receptionist screening settings: pass --config <file> with a JSON screening config ' +
        '(see docs/screening.md)',
    );
  }
  let config: ScreeningConfig;
  try {
    config = await fileConfigSource(opts.config).load();
  } catch (error) {
    throw new TalkError(`cardea talk cannot read --config ${opts.config}: ${(error as Error).message}`);
  }
  const speechKey = io.env[SPEECH_KEY_SECRET];
  if (speechKey === undefined || speechKey === '') {
    throw new TalkError(
      `cardea talk --voice needs a speech key: set ${SPEECH_KEY_SECRET} in the environment (an OpenAI API key)`,
    );
  }
  // The model is checked first: a missing one costs no download.
  const { llm, secrets, names } = io.llm ? { llm: io.llm, secrets: [], names: [] } : talkModelFromEnv(io.env);
  let serverBinary: string;
  try {
    serverBinary =
      io.serverBinary ??
      (await voiceServerBinary(io.env, home, { signal: io.signal, write: (line) => io.write(line) }));
  } catch (error) {
    if (io.signal.aborted) return []; // Ctrl-C during the download
    throw error;
  }

  const clock = { now: () => Date.now() };
  // The speech key is a secret like the model's: the guard keeps both out of replies.
  const safety = createSafetyFactories({
    limits: TALK_LIMITS,
    clock,
    secrets: () => [...secrets, speechKey],
    internalNames: () => names,
  });
  const labels = new Map(config.forwardTargets.map((t) => [t.id, t.label]));
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () => config,
    llm: async () => llm,
    summaryLlm: async () => llm,
    clock,
    newId: () => `voice-${Date.now().toString(36)}-${(++nextId).toString(36)}`,
    outcomeSink: printingOutcomeSink(io.write, (id) => labels.get(id), safety.withholds(config)),
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: TALK_LIMITS,
  });

  let salt = consoleDevSalt(slug.slug);
  try {
    const sys = await openSystemStore(home);
    try {
      salt = sys.contactSalt;
    } finally {
      await sys.close();
    }
  } catch {
    // No initialized home; fall back to the dev salt for standalone --config runs.
  }
  return serveVoice(
    {
      slug: slug.slug,
      host,
      salt,
      settings: LiveKitSettingsSchema.parse({}),
      serverBinary,
      speechKey,
      labelOf: (id) => labels.get(id),
    },
    io,
  );
}

async function serveVoice(desk: VoiceReceptionist, io: TalkVoiceIo): Promise<CallOutcome[]> {
  const outcomes: CallOutcome[] = [];
  // The install's voice ports (PANT-3634), as the service would use for its first receptionist.
  const blocks = resolveVoicePorts(io.env);
  const voice = await startLocalVoice({
    ...(blocks.basePort === undefined ? {} : { port: blocks.basePort }),
    ...(blocks.linkPort === undefined ? {} : { linkPort: blocks.linkPort }),
    ...desk,
    ...(io.port === undefined ? {} : { port: io.port }),
    ...(io.nodeBinary ? { nodeBinary: io.nodeBinary } : {}),
    ...(io.workerScript ? { workerScript: io.workerScript } : {}),
    log: { warn: (fields, msg) => io.write(`voice: ${msg}${fields.err ? ` (${String(fields.err)})` : ''}`) },
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  try {
    io.write(`Open this link in a browser on this machine (it works once): ${voice.link()}`);
    io.write('Transcript only, no audio is kept. A forward is simulated. Ctrl-C stops the voice page.');
    const aborted = new Promise<void>((resolve) => {
      if (io.signal.aborted) resolve();
      io.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const ended = await Promise.race([aborted.then(() => undefined), voice.ended]);
    if (ended?.reason === 'crashed') io.write(`voice: ${ended.message}`);
  } finally {
    await voice.stop();
  }
  return outcomes;
}
