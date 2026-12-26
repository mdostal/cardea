// The deep thinker behind the quick front model (PANT-3537, D129): which model it is when nobody chose one,
// and what a call costs with it. Its default is the strongest model of the front model's own company, so no
// second key is needed; a model of another company is `llm.<adapter>/<model>`, as `judge.model` has it.
import { brainOf } from '../../settings/schema.js';
import { modelsOf, type StudyProvider } from './model-study/ranking.js';
import { STUDY_SNAPSHOT } from './model-study/snapshot.js';
import type { LlmProviderId } from './models.js';

/** Each company's strong models, the default deep thinker first. A front model among them has nobody stronger behind it. */
const STRONG: Readonly<Partial<Record<LlmProviderId, readonly string[]>>> = Object.freeze({
  google: ['gemini-4-carbon', 'gemini-4-argon'],
  anthropic: ['claude-opus-5-5', 'claude-fable-5-2'],
  openai: ['gpt-6.1-terra'],
});

export interface NamedModel {
  /** `llm.<provider>`. */
  adapter: string;
  model: string;
}

const NAMED = /^(llm\.[a-z0-9-]+)\/(.+)$/;

/** A stored model name as adapter and model: `llm.<adapter>/<model>`, or a plain name of `own`. */
export function namedModel(chosen: string, own: string): NamedModel {
  const named = NAMED.exec(chosen);
  return named?.[1] !== undefined && named[2] !== undefined
    ? { adapter: named[1], model: named[2] }
    : { adapter: own, model: chosen };
}

const providerOf = (adapter: string): LlmProviderId => adapter.replace(/^llm\./, '') as LlmProviderId;

/** The stronger model of the front model's own company; undefined when there is none, or the front is one itself. */
export function defaultDeepModel(front: NamedModel): string | undefined {
  const strong = STRONG[providerOf(front.adapter)];
  return strong === undefined || strong.includes(front.model) ? undefined : strong[0];
}

/**
 * The deep thinker of a receptionist whose front model is `front`, or undefined when it talks with the quick
 * model only: `quick` was chosen, or nothing was and its company has no stronger model.
 */
export function deepModelOf(document: object, front: NamedModel): NamedModel | undefined {
  const { mode, model } = brainOf(document);
  if (mode === 'quick') return undefined;
  const chosen = model ?? defaultDeepModel(front);
  return chosen === undefined ? undefined : namedModel(chosen, front.adapter);
}

/** The deep models offered for a company, the default first. */
export const deepModelsOf = (adapter: string): readonly string[] => STRONG[providerOf(adapter)] ?? [];

/** The companies whose models can think behind the front. */
export const DEEP_ADAPTERS: readonly string[] = Object.keys(STRONG).map((provider) => `llm.${provider}`);

/** Jobs of the deep thinker in one typical call of a dozen replies: as many as the comparison of PANT-3537 saw. */
export const DEEP_JOBS_PER_CALL = 4;
/** A job against one reply of the study: it reads as much, and thinks and writes about twice as much. */
const JOB_WEIGHT = 2;

/** US dollars for one typical call by this model, as front or as deep thinker; null when the study never ran it. */
export function costOfCall(named: NamedModel, as: 'front' | 'deep'): number | null {
  const provider = providerOf(named.adapter);
  if (provider === 'openai-compatible') return 0;
  const row = modelsOf(STUDY_SNAPSHOT, provider as StudyProvider).find((model) => model.id === named.model);
  if (row === undefined) return null;
  if (as === 'front') return row.costCall;
  return row.costReply === null ? null : row.costReply * DEEP_JOBS_PER_CALL * JOB_WEIGHT;
}
