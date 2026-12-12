// Scripted conversations (s1-console-channel): a `*.convo.yaml` fixture lists
// what the caller types and what the model decides, and the runner replays it
// through the real host, engine, screening gate and console channel, with a
// fake model and a fake clock. The safety, phone and wizard stories replay the
// same fixtures.
//
// Format (YAML 1.2; the fixtures are written in its JSON-compatible flow style
// so they parse without a YAML dependency):
//   name:    what the conversation shows
//   caller:  the caller's lines, in order; end of input follows the last one
//   model:   one `TurnDecision` per model call, in order
//   expect:  { outcome, why?, replyContains?, replyExcludes? }
//   mode:    optional, `screen` (default) or `message_only`
import { readFile } from 'node:fs/promises';
import {
  type Clock,
  type ConversationLimits,
  defaultLimits,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type TurnDecision,
  TurnDecisionSchema,
} from '@cardea/conversation';
import { z } from 'zod';
import type {
  CallOutcome,
  ConversationHost,
  MessageRecord,
  OutcomeSink,
  ScreeningConfig,
} from '../contracts/index.js';
import { type ConversationEventBus, composeEvents, type SessionRef } from '../events/index.js';
import { createScreeningPolicy } from '../screening/index.js';
import { createConsoleChannel } from './console/adapter.js';
import { printingOutcomeSink } from './console/render.js';
import type { ConsoleTimers } from './console/session.js';
import { createConversationHost, type HostMode, unsafeDevGuard } from './host.js';
import { createLeakCheck } from './leak.js';

const ConvoScriptSchema = z.strictObject({
  name: z.string().min(1),
  mode: z.enum(['screen', 'message_only']).optional(),
  caller: z.array(z.string()),
  model: z.array(TurnDecisionSchema),
  expect: z.strictObject({
    outcome: z.enum(['forwarded', 'message_taken', 'ended']),
    why: z.string().optional(),
    replyContains: z.array(z.string()).optional(),
    replyExcludes: z.array(z.string()).optional(),
  }),
});

export type ConvoScript = z.infer<typeof ConvoScriptSchema>;

/**
 * Drops a comma that ends a flow sequence or mapping (`, ]`, `, }`): YAML flow
 * style allows it, and the repository formatter writes it. Commas inside
 * strings are kept.
 */
function withoutTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === ',' && /^\s*[\]}]/.test(text.slice(i + 1))) {
      // dropped
    } else {
      out += ch;
    }
  }
  return out;
}

/** Parses a fixture's text; a fixture that does not match the format fails naming the field. */
export function parseConvoScript(text: string, source = 'fixture'): ConvoScript {
  let data: unknown;
  try {
    data = JSON.parse(withoutTrailingCommas(text));
  } catch {
    throw new Error(`${source}: not a conversation fixture; write it in YAML flow style (JSON-compatible)`);
  }
  const parsed = ConvoScriptSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${source}: ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`);
  }
  return parsed.data;
}

export async function loadConvoScript(file: string): Promise<ConvoScript> {
  return parseConvoScript(await readFile(file, 'utf8'), file);
}

/** Token usage the scripted model reports per call: small, so the cost limit holds only when a test asks it to. */
export const SCRIPTED_USAGE = Object.freeze({ inputTokens: 1, outputTokens: 1 });

/** A fake `LlmAdapter` that answers with the listed decisions in order and fails once they run out. */
export function scriptedLlm(decisions: readonly TurnDecision[]): LlmAdapter & { readonly calls: number } {
  let calls = 0;
  return {
    id: 'llm.scripted',
    get calls() {
      return calls;
    },
    async generate<T>(_req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const decision = decisions[calls];
      calls += 1;
      if (decision === undefined) throw new LlmError('unavailable', false, 'the script has no more model decisions');
      return {
        value: structuredClone(decision) as T,
        usage: { ...SCRIPTED_USAGE },
        finishReason: 'stop',
        model: 'scripted',
      };
    },
  };
}

/** A fixed clock: a replay reads the same time every run, so transcripts are byte-identical. */
export const SCRIPT_EPOCH_MS = Date.UTC(2026, 0, 1);

const idleTimers: ConsoleTimers = { setInterval: () => 0, clearInterval: () => {} };

/** The placeholder contact-id salt for console sessions until the receptionist's own salt is in its settings. */
export function consoleDevSalt(slug: string): string {
  return `cardea-console-dev:${slug}`;
}

/** The numbers a config's targets carry, when it is the full setup; the contract shape carries none. */
export function targetNumbers(config: ScreeningConfig): string[] {
  return config.forwardTargets.flatMap((t) => {
    const e164 = (t as { e164?: unknown }).e164;
    return typeof e164 === 'string' ? [e164] : [];
  });
}

/**
 * What a console session must never print, for its guard and its printed
 * outcome: both rules variants, the target numbers and the secrets.
 */
export function consoleLeakShield(
  config: ScreeningConfig,
  secrets: readonly string[],
): { protectedTexts: { numbers: string[]; secrets: readonly string[] }; leaks: (text: string) => boolean } {
  const protectedTexts = { numbers: targetNumbers(config), secrets };
  const rulesTexts = [config, { ...config, forwardTargets: [] }].map((c) => createScreeningPolicy(c).rules().text);
  const check = createLeakCheck({ rulesTexts, ...protectedTexts });
  return { protectedTexts, leaks: (text) => check.leaks(text) };
}

export interface ScriptedRunOverrides {
  /** The receptionist's screening config; forward targets may carry numbers, which never reach the transcript. */
  config: ScreeningConfig;
  mode?: HostMode;
  limits?: ConversationLimits;
  callerLabel?: string;
  salt?: string;
  clock?: Clock;
  timers?: ConsoleTimers;
  /** Replaces the fixture's caller lines, e.g. an input that never ends for a silence test. */
  lines?: AsyncIterable<string>;
  /** Receives each transcript line as it is printed. */
  write?(line: string): void;
  /** Also gets the outcome; the transcript sink prints it either way. */
  outcomeSink?: OutcomeSink;
  /** Secrets the session holds; no reply or printed field may carry one. */
  secrets?: readonly string[];
  /** Publishes the session's conversation events, as the composition root would. */
  events?: ScriptedHostEvents;
}

export interface ScriptedRunResult {
  script: ConvoScript;
  transcript: string;
  lines: string[];
  outcome: CallOutcome;
  message?: MessageRecord;
}

async function* listed(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

/** Where a scripted host publishes its conversation events (ui-event-model). */
export interface ScriptedHostEvents {
  bus: ConversationEventBus;
  scopeId: string;
  channel: SessionRef['channel'];
}

export interface ScriptedHostOptions {
  config: ScreeningConfig;
  clock?: Clock;
  limits?: ConversationLimits;
  /** Receives the printed outcome lines. */
  write(line: string): void;
  outcomeSink?: OutcomeSink;
  secrets?: readonly string[];
  /** Decorates the host and the outcome sink with the event decorators, as the composition root does. */
  events?: ScriptedHostEvents;
}

export interface ScriptedHost {
  host: ConversationHost;
  /** The message the last session took, if any. */
  message(): MessageRecord | undefined;
}

/**
 * The real host over a fixture's model decisions with a fixed clock: the
 * console replay and the local channel tests (ui-talk-page) both run on it.
 */
export function createScriptedHost(script: ConvoScript, opts: ScriptedHostOptions): ScriptedHost {
  let nextId = 0;
  let message: MessageRecord | undefined;
  const labels = new Map(opts.config.forwardTargets.map((t) => [t.id, t.label]));
  const shield = consoleLeakShield(opts.config, opts.secrets ?? []);
  const printer = printingOutcomeSink(opts.write, (id) => labels.get(id), shield.leaks);
  const clock = opts.clock ?? { now: () => SCRIPT_EPOCH_MS };
  const sink: OutcomeSink = {
    async record(entry) {
      message = entry.message;
      await printer.record(entry);
      await opts.outcomeSink?.record(entry);
    },
  };
  const build = (outcomeSink: OutcomeSink): ConversationHost =>
    createConversationHost({
      loadConfig: async () => opts.config,
      llm: async () => scriptedLlm(script.model),
      clock,
      newId: () => `scripted-${String(++nextId).padStart(4, '0')}`,
      outcomeSink,
      guardFactory: (info) => unsafeDevGuard('test', info, shield.protectedTexts),
      limits: opts.limits ?? defaultLimits,
    });
  const events = opts.events;
  const host = events
    ? composeEvents({
        bus: events.bus,
        meta: { scopeId: events.scopeId, channel: events.channel, clock },
        outcomeSink: sink,
        host: ({ outcomeSink }) => build(outcomeSink ?? sink),
      }).host
    : build(sink);
  return { host, message: () => message };
}

/** Replays a fixture through the host and the console channel. */
export async function runScriptedConversation(
  file: string | ConvoScript,
  overrides: ScriptedRunOverrides,
): Promise<ScriptedRunResult> {
  const script = typeof file === 'string' ? await loadConvoScript(file) : file;
  const lines: string[] = [];
  const write = (line: string): void => {
    lines.push(line);
    overrides.write?.(line);
  };
  const scripted = createScriptedHost(script, {
    config: overrides.config,
    write,
    ...(overrides.clock ? { clock: overrides.clock } : {}),
    ...(overrides.limits ? { limits: overrides.limits } : {}),
    ...(overrides.outcomeSink ? { outcomeSink: overrides.outcomeSink } : {}),
    ...(overrides.secrets ? { secrets: overrides.secrets } : {}),
    ...(overrides.events ? { events: overrides.events } : {}),
  });

  const channel = createConsoleChannel({
    lines: overrides.lines ?? listed(script.caller),
    write,
    timers: overrides.timers ?? idleTimers,
    echoCaller: true,
    salt: overrides.salt ?? consoleDevSalt('scripted'),
    callerLabel: overrides.callerLabel ?? 'console',
    mode: overrides.mode ?? script.mode ?? 'screen',
    sessionRef: `script:${script.name}`,
  });
  await channel.run(scripted.host, new AbortController().signal);
  const outcome = channel.outcome;
  if (!outcome) throw new Error(`${script.name}: the session ended without an outcome`);
  const message = scripted.message();
  return { script, transcript: `${lines.join('\n')}\n`, lines, outcome, ...(message ? { message } : {}) };
}
