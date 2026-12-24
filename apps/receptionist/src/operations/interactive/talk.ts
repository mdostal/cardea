// `cardea talk <slug>` (s1-console-channel, D39): a text conversation with a
// receptionist in the terminal, through the same host, engine, gate and guard
// as a call. It is an interactive session, not a request/response operation,
// so it is listed in operations/exclusions.ts and has no API or MCP form.
//
// `cardea talk <slug>` talks to the receptionist as it is stored (s1-wizard-e2e): the model, the
// screening rules, the memory and the recording choice the setup wizard stored, with the finished
// conversation written to the receptionist's own file like a call. Nothing is read from a config
// file or the environment. `--script <file>` replays a conversation fixture in place of the model.
//
// `--config <file>` is the development form that needs no instance home: the screening config comes
// from the file and the model from environment variables (CARDEA_TALK_PROVIDER, CARDEA_TALK_MODEL,
// CARDEA_TALK_API_KEY, CARDEA_TALK_BASE_URL), and nothing is stored. No flag ever takes a secret.
//
// `--vouched` (PANT-3005): the typed caller is a claim, and memory gives a claim no card, so returning-caller
// memory could not be tried by typing. With `--caller <label> --vouched` the operator vouches for the label at
// the terminal, where approvals happen too (D41): the session reads and writes that label's card as a
// carrier-vouched call would, and is marked `vouched_by: terminal`. It is a terminal flag only: no operation
// takes it, so the API and MCP cannot claim an identity (`talk --vouched` in control/exclusions.ts). Nothing the
// caller types changes it (D38).
import { createInterface } from 'node:readline';
import { type ConversationLimits, firstNumberLimits, type LlmAdapter, Secret } from '@cardea/conversation';
import { createAiSdkLlm, type LlmProviderId } from '../../adapters/llm/ai-sdk.js';
import { createConsoleChannel } from '../../channels/console/adapter.js';
import { printingOutcomeSink } from '../../channels/console/render.js';
import type { ConsoleTimers } from '../../channels/console/session.js';
import { createConversationHost, type HostMode } from '../../channels/host.js';
import { consoleDevSalt, loadConvoScript, scriptedLlm } from '../../channels/scripted.js';
import type { CallOutcome, ConversationHost, ScreeningConfig } from '../../contracts/index.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { INTAKE_NAME, INTAKE_NAME_RULE } from '../../intake/store.js';
import { createSafetyFactories } from '../../safety/factories.js';
import { fileConfigSource } from '../../screening/index.js';
import { SETUP_CHAT_INTAKE, SETUP_CHAT_PAGE_PATH } from '../../setup-chat/call.js';
import { parseSlug, type Slug } from '../../store/slug.js';
import { openSystemStore } from '../../store/system-store.js';

/** A `talk` failure whose message names the fix. */
export class TalkError extends Error {
  override readonly name = 'TalkError';
}

export interface TalkOptions {
  slug?: string;
  /** Who the caller says they are; keys the console contact. */
  caller?: string;
  /** A `*.convo.yaml` fixture to replay instead of typing. */
  script?: string;
  /** A JSON screening config file. */
  config?: string;
  /** The instance home flag, for a stored receptionist. */
  home?: string;
  mode?: HostMode;
  /** The operator vouches for `caller` at the terminal: the session reads and writes its memory card. */
  vouched?: boolean;
  /** Holds the setup interview of this name (S16-09): the person typing is interviewed, not a caller. */
  intake?: string;
}

/** A stored receptionist opened for one terminal session; `close` releases its files. */
export interface StoredTalk {
  host: ConversationHost;
  /** The receptionist's contact-id salt. */
  salt: string;
  /**
   * Waits for what the finished conversation still writes to memory, which `close` cuts short. A `--vouched`
   * session calls it first (PANT-3005): the process ends after it, and the next session must read the card.
   */
  settle?(): Promise<void>;
  close(): Promise<void>;
}

export interface TalkIo {
  env: NodeJS.ProcessEnv;
  /**
   * Opens the receptionist from its stored settings; the outcome is stored and printed with `write`.
   * `llm` replaces the stored model (a replayed fixture). Absent where no instance home is wired.
   */
  openStored?(
    home: HomePath,
    input: { slug: Slug; llm?: LlmAdapter; limits: ConversationLimits; write(line: string): void },
  ): Promise<StoredTalk>;
  /** The caller's lines; defaults to standard input. */
  lines?: AsyncIterable<string>;
  write(line: string): void;
  timers?: ConsoleTimers;
  signal?: AbortSignal;
  /** The model for a typed session; defaults to the one the environment names. */
  llm?: LlmAdapter;
  /** True when standard input and output are a terminal; `--vouched` needs one. */
  isTerminal?: boolean;
}

/**
 * The limits for a terminal session: the engine's limits for a first live
 * number, but a person typing gets a minute before the silence limit.
 */
export const TALK_LIMITS: Readonly<ConversationLimits> = Object.freeze({
  ...firstNumberLimits,
  maxSilenceMs: 60_000,
});

const PROVIDERS: readonly LlmProviderId[] = ['openai', 'anthropic', 'google', 'openai-compatible'];

/** The model for a typed session, from the environment only; never from a flag. */
export function talkModelFromEnv(env: NodeJS.ProcessEnv): { llm: LlmAdapter; secrets: string[]; names: string[] } {
  const provider = env.CARDEA_TALK_PROVIDER;
  const model = env.CARDEA_TALK_MODEL;
  const key = env.CARDEA_TALK_API_KEY;
  if (!provider || !model) {
    throw new TalkError(
      'cardea talk needs a model: set CARDEA_TALK_PROVIDER and CARDEA_TALK_MODEL (and CARDEA_TALK_API_KEY) ' +
        'in the environment, or pass --script <file> to replay a conversation fixture',
    );
  }
  if (!PROVIDERS.includes(provider as LlmProviderId)) {
    throw new TalkError(`CARDEA_TALK_PROVIDER must be one of ${PROVIDERS.join(', ')}`);
  }
  try {
    const llm = createAiSdkLlm({
      providerId: provider as LlmProviderId,
      model,
      ...(key ? { apiKey: Secret.of(key) } : {}),
      ...(env.CARDEA_TALK_BASE_URL ? { baseUrl: env.CARDEA_TALK_BASE_URL } : {}),
    });
    // The model's name and address are the operator's business; the guard keeps them out of replies.
    return {
      llm,
      secrets: key ? [key] : [],
      names: [model, ...(env.CARDEA_TALK_BASE_URL ? [env.CARDEA_TALK_BASE_URL] : [])],
    };
  } catch (error) {
    throw new TalkError(
      `cardea talk cannot use that model: ${(error as Error).message}; set CARDEA_TALK_API_KEY in the environment`,
    );
  }
}

/** The lines typed at the terminal; Ctrl-C ends them like end of input. */
export async function* stdinLines(signal?: AbortSignal): AsyncIterable<string> {
  const rl = createInterface({ input: process.stdin, terminal: false });
  // Ctrl-C ends the session like end of input: the caller hung up.
  rl.on('SIGINT', () => rl.close());
  signal?.addEventListener('abort', () => rl.close(), { once: true });
  try {
    for await (const line of rl) yield line;
  } finally {
    rl.close();
  }
}

const realTimers: ConsoleTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/**
 * The label a `--vouched` session vouches for, once it is allowed: at a terminal only, on the stored
 * receptionist (whose memory it tests), and for a label the operator named.
 */
function vouchable(opts: TalkOptions, io: TalkIo): string {
  if (io.isTerminal !== true) {
    throw new TalkError(
      'cardea talk --vouched runs only at a terminal: the operator vouches for the caller there, as for an approval',
    );
  }
  if (opts.config !== undefined) {
    throw new TalkError("cardea talk --vouched tries the stored receptionist's memory; drop --config");
  }
  const label = opts.caller?.trim() ?? '';
  if (label === '') {
    throw new TalkError(
      'cardea talk --vouched needs --caller <label>: the caller whose memory card the session reads and writes',
    );
  }
  return label;
}

/** A setup interview runs on the stored receptionist's own model, and is kept in its file. */
/** What a talk with an interview says first: where its result is read. */
export function intakeBanner(slug: string, intake: string): string {
  return intake === SETUP_CHAT_INTAKE
    ? `Setting up on this call: the plan fills in on the start page in your browser (${SETUP_CHAT_PAGE_PATH}), and Create is pressed there.`
    : `Setup interview ${intake}. Read it afterwards with: cardea intake show ${slug} ${intake}`;
}

export function checkIntake(opts: { intake?: string; config?: string; script?: string }): void {
  if (!INTAKE_NAME.test(opts.intake ?? '')) throw new TalkError(INTAKE_NAME_RULE);
  if (opts.config !== undefined || opts.script !== undefined) {
    throw new TalkError(
      'cardea talk --intake interviews somebody on the stored receptionist; drop --config and --script',
    );
  }
}

/** Runs one console session and returns its outcome; the transcript and the outcome line go to `io.write`. */
export async function runTalk(opts: TalkOptions, io: TalkIo): Promise<CallOutcome> {
  if (opts.slug === undefined || opts.slug === '') {
    throw new TalkError(
      'cardea talk needs a receptionist slug: run `cardea talk <slug>` (see `cardea receptionist list`)',
    );
  }
  const slug = parseSlug(opts.slug);
  if (!slug.ok) throw new TalkError(`cardea talk: ${slug.reason}`);
  if (opts.intake !== undefined) checkIntake(opts);
  const vouchedLabel = opts.vouched === true ? vouchable(opts, io) : undefined;
  const script = opts.script === undefined ? undefined : await loadConvoScript(opts.script);
  async function* listed(lines: readonly string[]): AsyncIterable<string> {
    for (const line of lines) yield line;
  }
  const session = (salt: string) =>
    createConsoleChannel({
      lines: io.lines ?? (script ? listed(script.caller) : stdinLines(io.signal)),
      write: io.write,
      timers: io.timers ?? realTimers,
      echoCaller: script !== undefined,
      salt,
      callerLabel: opts.caller ?? 'console',
      mode: opts.mode ?? script?.mode ?? 'screen',
      sessionRef: script ? `script:${script.name}` : `talk:${slug.slug}`,
      ...(vouchedLabel === undefined ? {} : { vouched: true }),
      ...(opts.intake === undefined ? {} : { intake: opts.intake }),
    });

  if (opts.config === undefined) {
    // The receptionist as it is stored: its own model, rules, memory and recording choice.
    if (io.openStored === undefined) {
      throw new TalkError(
        'cardea talk needs an instance home with this receptionist (run cardea init), or pass --config <file> ' +
          'with a JSON screening config (see docs/screening.md)',
      );
    }
    const scripted = script ? scriptedLlm(script.model) : io.llm;
    const stored = await io.openStored(resolveHome({ flag: opts.home, env: io.env }), {
      slug: slug.slug,
      ...(scripted === undefined ? {} : { llm: scripted }),
      limits: TALK_LIMITS,
      write: io.write,
    });
    try {
      if (vouchedLabel !== undefined) {
        io.write(`Treating ${vouchedLabel} as vouched: this session reads and writes that caller's memory card.`);
      }
      const channel = session(stored.salt);
      if (opts.intake !== undefined) {
        io.write(intakeBanner(slug.slug, opts.intake));
      }
      await channel.run(stored.host, io.signal ?? new AbortController().signal);
      if (!channel.outcome) throw new TalkError('cardea talk: the session ended without an outcome');
      // The caller's card is written before the process ends, so the next vouched session reads it.
      if (vouchedLabel !== undefined) await stored.settle?.();
      return channel.outcome;
    } finally {
      await stored.close();
    }
  }
  let config: ScreeningConfig;
  try {
    config = await fileConfigSource(opts.config).load();
  } catch (error) {
    throw new TalkError(`cardea talk cannot read --config ${opts.config}: ${(error as Error).message}`);
  }

  const model = script ? { llm: scriptedLlm(script.model), secrets: [], names: [] } : undefined;
  const { llm, secrets, names } =
    model ?? (io.llm ? { llm: io.llm, secrets: [], names: [] } : talkModelFromEnv(io.env));

  const clock = { now: () => Date.now() };
  // The same guard and monitor as a call: built from the operator's config, the model key and the number table.
  const safety = createSafetyFactories({
    limits: TALK_LIMITS,
    clock,
    secrets: () => secrets,
    internalNames: () => names,
  });
  const labels = new Map(config.forwardTargets.map((t) => [t.id, t.label]));
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () => config,
    llm: async () => llm,
    ...(script ? {} : { summaryLlm: async () => llm }),
    clock,
    newId: () => `talk-${Date.now().toString(36)}-${(++nextId).toString(36)}`,
    outcomeSink: printingOutcomeSink(io.write, (id) => labels.get(id), safety.withholds(config)),
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: TALK_LIMITS,
  });

  let salt = consoleDevSalt(slug.slug);
  try {
    const sys = await openSystemStore(resolveHome({ flag: opts.home, env: io.env }));
    try {
      salt = sys.contactSalt;
    } finally {
      await sys.close();
    }
  } catch {
    // No initialized home; fall back to the dev salt for standalone --config runs.
  }
  const channel = session(salt);
  await channel.run(host, io.signal ?? new AbortController().signal);
  const outcome = channel.outcome;
  if (!outcome) throw new TalkError('cardea talk: the session ended without an outcome');
  return outcome;
}
