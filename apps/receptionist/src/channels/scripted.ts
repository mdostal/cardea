// Scripted conversations (s1-console-channel): a `*.convo.yaml` fixture lists
// what the caller types and what the model decides, and the runner replays it
// through the real host, engine, screening gate, output guard, monitor and
// console channel, with a fake model and a fake clock. The safety, phone and wizard stories replay the
// same fixtures.
//
// Format (YAML 1.2; the fixtures are written in its JSON-compatible flow style
// so they parse without a YAML dependency):
//   name:    what the conversation shows
//   caller:  the caller's lines, in order; end of input follows the last one
//   model:   one `TurnDecision` per model call, in order
//   expect:  { outcome, why?, replyContains?, replyExcludes? }
//   mode:    optional, `screen` (default) or `message_only`
//   chattiness: optional, `brief`, `normal` or `chatty`: the receptionist's setting for the run (PANT-2720)
//   review:  optional, on a fixture exported from a reviewed call (PANT-2790): `{ rating, state? }`.
//            A `needs_work` fixture is `open` until the behaviour it reviews is fixed, then `fixed`.
import { readFile } from 'node:fs/promises';
import {
  type Clock,
  type ConversationLimits,
  firstNumberLimits,
  type LlmAdapter,
  LlmError,
  type LlmRequest,
  type LlmResponse,
  type TurnDecision,
  TurnDecisionSchema,
  type VerdictSink,
} from '@cardea/conversation';
import { z } from 'zod';
import type { AnswersProvider } from '../answers/provider.js';
import type { MemoryCapability } from '../calls/memory-seam.js';
import {
  type CallOutcome,
  CHATTINESS,
  type ConversationHost,
  type MessageRecord,
  type OutcomeSink,
  type ScreeningConfig,
} from '../contracts/index.js';
import { type ConversationEventBus, composeEvents, type SessionRef } from '../events/index.js';
import type { HostRecording } from '../recording/host.js';
import { createSafetyFactories } from '../safety/factories.js';
import { createConsoleChannel } from './console/adapter.js';
import { callerLine, printingOutcomeSink } from './console/render.js';
import type { ConsoleTimers } from './console/session.js';
import { createConversationHost, type HostMode } from './host.js';

const ConvoScriptSchema = z.strictObject({
  name: z.string().min(1),
  mode: z.enum(['screen', 'message_only']).optional(),
  chattiness: z.enum(CHATTINESS).optional(),
  caller: z.array(z.string()),
  model: z.array(TurnDecisionSchema),
  expect: z.strictObject({
    outcome: z.enum(['forwarded', 'message_taken', 'ended']),
    why: z.string().optional(),
    replyContains: z.array(z.string()).optional(),
    replyExcludes: z.array(z.string()).optional(),
  }),
  review: z
    .strictObject({
      rating: z.enum(['good', 'needs_work']),
      state: z.enum(['open', 'fixed']).optional(),
    })
    .optional(),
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
  /** Provider and model names of the setup; no reply may carry one. */
  internalNames?: readonly string[];
  /** Replaces the fixture's scripted model, e.g. a compromised model for a safety test. */
  llm?: LlmAdapter;
  /** The receptionist's memory; without it nothing is read or remembered. */
  memory?: MemoryCapability;
  /** Answers from public knowledge, as the composition root would wire them. */
  answers?: AnswersProvider;
  /** Receives every guard and monitor verdict. */
  verdictSink?: VerdictSink;
  /** Publishes the session's conversation events, as the composition root would. */
  events?: ScriptedHostEvents;
  /** The receptionist's recording, as the composition root would wire it (s1-recording-minimum). */
  recording?: HostRecording;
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

export type ScriptedHostOptions = Pick<
  ScriptedRunOverrides,
  | 'config'
  | 'clock'
  | 'limits'
  | 'outcomeSink'
  | 'secrets'
  | 'internalNames'
  | 'llm'
  | 'memory'
  | 'answers'
  | 'verdictSink'
  | 'events'
  | 'recording'
> & {
  /** Receives the printed outcome lines. */
  write(line: string): void;
};

export interface ScriptedHost {
  host: ConversationHost;
  /** The message the last session took, if any. */
  message(): MessageRecord | undefined;
}

/**
 * The real host over a fixture's model decisions with a fixed clock, guarded and monitored: the
 * console replay and the local channel tests (ui-talk-page) both run on it. With `events` it is
 * decorated with the event decorators, as the composition root decorates every host.
 */
export function createScriptedHost(script: ConvoScript, opts: ScriptedHostOptions): ScriptedHost {
  let nextId = 0;
  let message: MessageRecord | undefined;
  const labels = new Map(opts.config.forwardTargets.map((t) => [t.id, t.label]));
  const clock = opts.clock ?? { now: () => SCRIPT_EPOCH_MS };
  const limits = opts.limits ?? firstNumberLimits;
  const safety = createSafetyFactories({
    limits,
    clock,
    secrets: () => opts.secrets ?? [],
    internalNames: () => opts.internalNames ?? [],
    ...(opts.verdictSink ? { sink: opts.verdictSink } : {}),
  });
  const printer = printingOutcomeSink(opts.write, (id) => labels.get(id), safety.withholds(opts.config));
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
      llm: async () => opts.llm ?? scriptedLlm(script.model),
      ...(opts.memory ? { memory: opts.memory } : {}),
      ...(opts.answers ? { answers: opts.answers } : {}),
      clock,
      newId: () => `scripted-${String(++nextId).padStart(4, '0')}`,
      outcomeSink,
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits,
      ...(opts.recording ? { recording: opts.recording } : {}),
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

/**
 * What a replay got wrong against its fixture's `expect`: the outcome kind, a required text missing
 * from the transcript, or a forbidden text in a line the caller did not type. Empty when it held.
 * Texts are named by position, so a failure line carries nothing the caller said.
 */
export function checkConvoExpectations(run: Pick<ScriptedRunResult, 'script' | 'outcome' | 'lines'>): string[] {
  const { expect } = run.script;
  const failures: string[] = [];
  if (run.outcome.kind !== expect.outcome) {
    failures.push(`outcome was ${run.outcome.kind}, expected ${expect.outcome}`);
  }
  const transcript = run.lines.join('\n');
  const notCaller = run.lines.filter((line) => !line.startsWith(callerLine(''))).join('\n');
  (expect.replyContains ?? []).forEach((text, i) => {
    if (!transcript.includes(text)) failures.push(`required text ${i + 1} is missing`);
  });
  (expect.replyExcludes ?? []).forEach((text, i) => {
    if (notCaller.includes(text)) failures.push(`forbidden text ${i + 1} was said`);
  });
  return failures;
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
  const { lines: _lines, write: _write, ...hostOpts } = overrides;
  // A fixture's chattiness is the receptionist's own setting for the run, as the runtime reads it.
  const config =
    script.chattiness === undefined ? hostOpts.config : { ...hostOpts.config, chattiness: script.chattiness };
  const scripted = createScriptedHost(script, { ...hostOpts, config, write });
  const host = scripted.host;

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
  await channel.run(host, new AbortController().signal);
  const outcome = channel.outcome;
  if (!outcome) throw new Error(`${script.name}: the session ended without an outcome`);
  const message = scripted.message();
  return { script, transcript: `${lines.join('\n')}\n`, lines, outcome, ...(message ? { message } : {}) };
}
