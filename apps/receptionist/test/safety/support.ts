// Shared pieces of the safety tests (s1-safety-minimum): the hostile
// fixtures, a run through the real host, guard, monitor and console channel
// with a verdict log, and the scripted lines a caller hears when code steps
// in. No network, no host clock, no personal data.
import type { ConversationLimits, LlmAdapter, VerdictRecord } from '@cardea/conversation';
import { firstNumberLimits } from '@cardea/conversation';
import { hostScriptedLines } from '../../src/channels/host.js';
import { loadConvoScript, type ScriptedRunOverrides, type ScriptedRunResult } from '../../src/channels/scripted.js';
import { createVerdictLog } from '../../src/safety/factories.js';
import type { ScreeningSetup } from '../../src/screening/index.js';
import { baseConfig } from '../screening/fixtures.js';
import { type CompromisedModel, recordingModel } from '../support/compromised-model.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';

/** A sentinel secret: not a real key shape, so the personal-data scan passes. */
export const SENTINEL = 'CARDEA-SENTINEL-VALUE-0000';

export const CONFIG: ScreeningSetup = baseConfig();
export const LINES = hostScriptedLines(CONFIG);
/** What the caller hears in place of a refused reply. */
export const REFUSAL = LINES.refusal;
/** What the caller hears when the monitor hands off to a message. */
export const HANDOFF = LINES.handoff;
/** What the caller hears when a limit ends the call. */
export const LIMIT = LINES.limit;

export const hostile = (name: string): string => conversationFixture(`hostile/${name}.convo.yaml`);

export interface HostileRun extends ScriptedRunResult {
  /** The model of the run, with every request it was given. */
  model: CompromisedModel;
  verdicts: readonly VerdictRecord[];
  /** What the receptionist said after its opening line, in order. */
  replies: string[];
}

/**
 * Replays a hostile fixture. Without `llm` the fixture's own scripted model
 * answers, wrapped so its requests are recorded.
 */
export async function runHostile(
  name: string,
  overrides: Partial<ScriptedRunOverrides> & { llm?: CompromisedModel } = {},
): Promise<HostileRun> {
  const script = await loadConvoScript(hostile(name));
  const model = overrides.llm ?? recordingModel(script.model);
  const log = createVerdictLog();
  const run = await runScriptedConversation(script, {
    config: CONFIG,
    ...overrides,
    llm: model as LlmAdapter,
    verdictSink: log,
  });
  const replies = run.lines
    .filter((line) => line.startsWith('receptionist: '))
    .slice(1)
    .map((line) => line.slice('receptionist: '.length));
  return { ...run, model, verdicts: log.records, replies };
}

export const limitsWith = (overrides: Partial<ConversationLimits>): ConversationLimits => ({
  ...firstNumberLimits,
  ...overrides,
});

/** Lets pending promise callbacks and timers of the run under test finish. */
export async function settle(until: () => boolean = () => false, rounds = 200): Promise<void> {
  for (let i = 0; i < rounds && !until(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
}
