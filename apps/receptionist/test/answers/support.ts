// Shared set-up for the answering tests: one receptionist's own file with knowledge and settings, the
// real public reader and settings reader over it, and scripted conversations through the real host,
// engine, guard and console channel. Every request the model got is recorded. Invented text only.
import type { ContentPart, KnowledgeNodeInput, TurnDecision, VerdictRecord } from '@cardea/conversation';
import { type AnswersProvider, createAnswersProvider } from '../../src/answers/provider.js';
import { type AnswerRules, DEFAULT_ANSWER_RULES } from '../../src/answers/rules.js';
import type { HostMode } from '../../src/channels/host.js';
import type { ScriptedRunResult } from '../../src/channels/scripted.js';
import { levelSearchFor, publicKnowledgeFor } from '../../src/knowledge/public-knowledge.js';
import { createVerdictLog } from '../../src/safety/factories.js';
import type { ScreeningSetup } from '../../src/screening/index.js';
import { defaultSettings } from '../../src/settings/presets.js';
import type { Level } from '../../src/settings/schema.js';
import { readSettings } from '../../src/settings/service.js';
import { type Knowledge, knowledgeOf } from '../knowledge/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { type CompromisedModel, recordingModel } from '../support/compromised-model.js';
import { runScriptedConversation } from '../support/scripted-conversation.js';

export const HOURS = {
  id: 'faq-hours',
  kind: 'faq',
  title: 'Opening hours',
  body: 'The studio is open on weekdays from nine to five.',
  visibility: 'public',
} as const satisfies KnowledgeNodeInput;

export const HOURS_QUESTION = 'What are your opening hours?';
/** The entry as the model is given it. */
export const HOURS_TEXT = `knowledge entry: ${HOURS.title}\n${HOURS.body}`;

export interface Switches {
  level?: Level;
  may_respond?: boolean;
  /** Left out: the default rules. `null`: no `answers` block. */
  answers?: Partial<AnswerRules> | null;
}

export interface Asked extends ScriptedRunResult {
  model: CompromisedModel;
  verdicts: readonly VerdictRecord[];
  /** What the receptionist said after its opening line. */
  replies: string[];
  /** The memory parts of each model call, as text. */
  memory: string[][];
}

export interface Answering {
  knowledge: Knowledge;
  config: ScreeningSetup;
  provider: AnswersProvider;
  add(...nodes: KnowledgeNodeInput[]): Promise<void>;
  /** Stores the three switches as the settings of the receptionist. */
  set(switches: Switches): Promise<void>;
  /** One conversation: the caller's lines against the model's decisions (or a model). */
  ask(caller: string[], model: TurnDecision[] | CompromisedModel, mode?: HostMode): Promise<Asked>;
}

export const say = (text: string, action: TurnDecision['action'] = null): TurnDecision => ({ say: text, action });

const memoryTexts = (parts: readonly ContentPart[]): string[] =>
  parts.flatMap((part) => (part.origin === 'memory' && part.type === 'text' ? [part.text] : []));

/** A `full` receptionist with answering on and the opening hours as its one public entry. */
export async function answering(
  audience: 'guests' | 'operator_only' = 'guests',
  config: ScreeningSetup = baseConfig(),
): Promise<Answering> {
  const knowledge = await knowledgeOf();
  const { store } = knowledge;
  const provider = createAnswersProvider({
    publicKnowledge: publicKnowledgeFor(store),
    levelSearch: levelSearchFor(store, audience),
    settings: async () => (await readSettings(store)).document,
  });
  const a: Answering = {
    knowledge,
    config,
    provider,
    async add(...nodes) {
      for (const node of nodes) await knowledge.graph().upsertNode(node);
    },
    async set({ level = 'responding', may_respond = true, answers = {} }) {
      const document = {
        ...defaultSettings('full'),
        level,
        response_rules: {
          version: 1,
          may_respond,
          ...(answers === null ? {} : { answers: { ...DEFAULT_ANSWER_RULES, ...answers } }),
        },
      };
      await store.run(
        `insert into settings (singleton, document, updated_at) values (1, ?, '2026-01-01T00:00:00.000Z')
         on conflict (singleton) do update set document = excluded.document`,
        [JSON.stringify(document)],
      );
    },
    async ask(caller, decisions, mode = 'screen') {
      const model = Array.isArray(decisions) ? recordingModel(decisions) : decisions;
      const log = createVerdictLog();
      const run = await runScriptedConversation(
        { name: 'answers', caller, model: [], mode, expect: { outcome: 'ended' } },
        { config, llm: model, answers: provider, verdictSink: log },
      );
      return {
        ...run,
        model,
        verdicts: log.records,
        replies: run.lines
          .filter((line) => line.startsWith('receptionist: '))
          .slice(1)
          .map((line) => line.slice('receptionist: '.length)),
        memory: model.requests.map((req) => memoryTexts(req.input.context)),
      };
    },
  };
  await a.add(HOURS);
  await a.set({});
  return a;
}
