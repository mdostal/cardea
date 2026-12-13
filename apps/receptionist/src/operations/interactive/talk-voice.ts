// `cardea talk <slug> --voice` (s1-livekit-runtime): talk to a receptionist by voice in a browser on
// this machine. It starts the local LiveKit server and agent worker, prints a one-time loopback link to
// the talk page and runs until Ctrl-C or until the server or the worker ends. Like `cardea talk` it is an
// interactive session, listed in operations/exclusions.ts.
//
// The screening config and the model come from `--config <file>` and the CARDEA_TALK_* environment, as
// for a typed session. The speech key comes from OPENAI_API_KEY in the environment, never from a flag.
// The server binary is CARDEA_LIVEKIT_SERVER when set (an absolute path; LiveKit publishes no macOS
// release), otherwise the pinned livekit-server under the home.
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { LlmAdapter } from '@cardea/conversation';
import { LiveKitSettingsSchema, SPEECH_KEY_SECRET } from '../../adapters/voice-runtime/livekit/descriptor.js';
import { DEFAULT_SIGNAL_PORT, startLocalVoice } from '../../adapters/voice-runtime/livekit/local.js';
import { LIVEKIT_SERVER_PINS } from '../../adapters/voice-runtime/livekit/pins.js';
import { printingOutcomeSink } from '../../channels/console/render.js';
import { createConversationHost } from '../../channels/host.js';
import { consoleDevSalt } from '../../channels/scripted.js';
import type { CallOutcome, ScreeningConfig } from '../../contracts/index.js';
import { resolveHome } from '../../home/resolve.js';
import { createSafetyFactories } from '../../safety/factories.js';
import { fileConfigSource } from '../../screening/index.js';
import { parseSlug } from '../../store/slug.js';
import { binaryPath } from '../../tunnel/binary.js';
import { TALK_LIMITS, TalkError, talkModelFromEnv } from './talk.js';

export interface TalkVoiceOptions {
  slug?: string;
  config?: string;
  home?: string;
}

export interface TalkVoiceIo {
  env: NodeJS.ProcessEnv;
  write(line: string): void;
  /** Aborting it stops the voice session; the CLI aborts on SIGINT and SIGTERM. */
  signal: AbortSignal;
  llm?: LlmAdapter;
  /** Overrides for tests. */
  serverBinary?: string;
  nodeBinary?: string;
  workerScript?: string;
  port?: number;
}

/** The livekit-server to run: CARDEA_LIVEKIT_SERVER, or the pinned one under the home. */
export function voiceServerBinary(env: NodeJS.ProcessEnv, home: string): string {
  const configured = env.CARDEA_LIVEKIT_SERVER;
  if (configured !== undefined && configured !== '') {
    if (!isAbsolute(configured)) throw new TalkError('CARDEA_LIVEKIT_SERVER must be an absolute path');
    if (!existsSync(configured)) throw new TalkError(`cardea talk --voice: no livekit-server at ${configured}`);
    return configured;
  }
  const pinned = binaryPath(home, LIVEKIT_SERVER_PINS);
  if (!existsSync(pinned)) {
    throw new TalkError(
      `cardea talk --voice needs livekit-server ${LIVEKIT_SERVER_PINS.version}: run \`cardea init\` and download ` +
        'the pinned release, or install livekit-server yourself and set CARDEA_LIVEKIT_SERVER to its absolute path',
    );
  }
  return pinned;
}

/** Runs the voice page until the signal aborts or the server or worker ends; returns every outcome. */
export async function runTalkVoice(opts: TalkVoiceOptions, io: TalkVoiceIo): Promise<CallOutcome[]> {
  if (opts.slug === undefined || opts.slug === '') {
    throw new TalkError('cardea talk --voice needs a receptionist slug: run `cardea talk <slug> --voice`');
  }
  const slug = parseSlug(opts.slug);
  if (!slug.ok) throw new TalkError(`cardea talk: ${slug.reason}`);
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
  const serverBinary = io.serverBinary ?? voiceServerBinary(io.env, resolveHome({ flag: opts.home, env: io.env }));
  const { llm, secrets, names } = io.llm ? { llm: io.llm, secrets: [], names: [] } : talkModelFromEnv(io.env);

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

  const outcomes: CallOutcome[] = [];
  const voice = await startLocalVoice({
    slug: slug.slug,
    host,
    salt: consoleDevSalt(slug.slug),
    settings: LiveKitSettingsSchema.parse({}),
    serverBinary,
    speechKey,
    labelOf: (id) => labels.get(id),
    port: io.port ?? DEFAULT_SIGNAL_PORT,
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
