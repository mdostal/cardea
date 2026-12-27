// Which models one receptionist thinks with, for the settings screens and agents (PANT-3537): the quick front
// model, the deep thinker behind it, what else could take its place and what 100 calls cost. Read from settings
// and the study's figures; no model is called.
import type { AdapterDescriptor } from '@cardea/conversation';
import {
  costOfCall,
  DEEP_ADAPTERS,
  deepModelOf,
  deepModelsOf,
  defaultDeepModel,
  type NamedModel,
} from '../adapters/llm/deep.js';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { PRICES_AS_OF } from '../adapters/prices.js';
import { type BrainMode, brainOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

const COMPANY: Readonly<Record<string, string>> = {
  'llm.google': 'Google',
  'llm.anthropic': 'Anthropic',
  'llm.openai': 'OpenAI',
  'llm.openai-compatible': 'Your own server',
};
const companyOf = (adapter: string) => COMPANY[adapter] ?? adapter;

/** US dollars for 100 typical calls, to the cent; null when the price of a model is not known. */
const hundred = (...calls: (number | null)[]): number | null =>
  calls.some((cost) => cost === null)
    ? null
    : Math.round(calls.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) * 10_000) / 100;

export interface ThinkingModel {
  adapter: string;
  company: string;
  model: string;
}

export interface Thinking {
  mode: BrainMode | 'default';
  /** What the next conversation does. */
  now: BrainMode;
  front: ThinkingModel | null;
  deep: ThinkingModel | null;
  /** Why no deep thinker runs although one was chosen, or null. */
  problem: string | null;
  quick_cost: number | null;
  /** With the deep thinker in use, or the usual one when it is off. */
  layered_cost: number | null;
  choices: (ThinkingModel & { usual: boolean; ready: boolean; cost: number | null })[];
  prices_as_of: string;
}

const shown = ({ adapter, model }: NamedModel): ThinkingModel => ({ adapter, company: companyOf(adapter), model });

export async function readThinking(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
): Promise<Thinking> {
  const document = await readReceptionistFile(home, slug, async (db) => (await readSettings(db)).document);
  const brain = brainOf(document);
  const mode = brain.mode ?? 'default';
  const runtime = mechanism.open(home);
  try {
    const choice = await runtime.choose(slug, 'llm');
    const model = (choice?.settings as { model?: unknown } | undefined)?.model;
    if (choice === undefined || choice === null || typeof model !== 'string') {
      return {
        mode,
        now: 'quick',
        front: null,
        deep: null,
        problem: null,
        quick_cost: null,
        layered_cost: null,
        choices: [],
        prices_as_of: PRICES_AS_OF,
      };
    }
    const front: NamedModel = { adapter: choice.adapterId, model };
    const keyStored = async (adapter: string): Promise<boolean> => {
      if (adapter === front.adapter) return true;
      const descriptor = mechanism.registry.get(adapter) as AdapterDescriptor<string> | undefined;
      if (descriptor === undefined) return false;
      return (await runtime.access.secretsFor(slug, descriptor).get(LLM_KEY_SECRET)) !== undefined;
    };
    const deep = deepModelOf(brain, front);
    const problem =
      deep !== undefined && !(await keyStored(deep.adapter))
        ? `There is no key for ${companyOf(deep.adapter)}, so the quick model works alone.`
        : null;
    const usual = defaultDeepModel(front);
    const behind = deep ?? (usual === undefined ? undefined : { adapter: front.adapter, model: usual });
    const quick = costOfCall(front, 'front');
    const choices: Thinking['choices'] = [];
    // Its own company first: no second key is needed there.
    for (const adapter of [...DEEP_ADAPTERS].sort(
      (a, b) => Number(b === front.adapter) - Number(a === front.adapter),
    )) {
      const stored = await keyStored(adapter);
      for (const name of deepModelsOf(adapter)) {
        const candidate = { adapter, model: name };
        if (adapter === front.adapter && name === front.model) continue;
        choices.push({
          ...shown(candidate),
          usual: adapter === front.adapter && name === usual,
          ready: stored,
          cost: hundred(quick, costOfCall(candidate, 'deep')),
        });
      }
    }
    return {
      mode,
      now: deep === undefined || problem !== null ? 'quick' : 'layered',
      front: shown(front),
      deep: deep === undefined ? null : shown(deep),
      problem,
      quick_cost: hundred(quick),
      layered_cost: behind === undefined ? null : hundred(quick, costOfCall(behind, 'deep')),
      choices,
      prices_as_of: PRICES_AS_OF,
    };
  } finally {
    await runtime.close();
  }
}
