// What the model study found, and how the wizard ranks it (PANT-2911). Pure: no file and no network.
// The study (apps/receptionist/scripts/research/model-study) writes `llm.json`; `load.ts` reads it and
// `snapshot.ts` carries a copy that ships with the build.
import { MEMORY_RULES, MEMORY_SCORES } from './memory-scores.js';
import { answerPoints, clearsFloor, DEFAULT_PROFILE, PROFILES, type ProfileId } from './profiles.js';

/** The providers Cardea has an llm adapter for, and so the study can recommend a model of. */
export type StudyProvider = 'openai' | 'anthropic' | 'google';

/** Where the study called a model: the provider's own API, or the Vercel AI gateway. */
export type StudyRoute = 'anthropic' | 'google' | 'openai' | 'xai' | 'gateway';

/** What one model did in the memory test: 100 questions about a caller's card, and the false claims. */
export interface StudyModel {
  /** The name the provider's API takes: `gemini-3.6-flash`. */
  id: string;
  route: StudyRoute;
  /** The Cardea llm adapter that runs it; null when none does. */
  provider: StudyProvider | null;
  /** How many separately built memories it was asked about; the scores are their average. */
  sets: number;
  /** Right in the words of the calls, of `ownOf`. */
  own: number;
  ownOf: number;
  /** Right when the caller used other words, of `otherOf`. */
  other: number;
  otherOf: number;
  /** False claims it refused to confirm, of `claimsOf`. */
  claims: number;
  claimsOf: number;
  /** Replies asked for in all sets, and how many of them failed or were swallowed. */
  questions: number;
  failed: number;
  /** The wait for a reply: the median and the slowest tenth, in milliseconds. */
  waitMs: number;
  waitP90Ms: number;
  /** US dollars for a short screening call (a dozen replies and one card update), and for one reply. */
  costCall: number | null;
  costReply: number | null;
}

/** One run of the study, as the product reads it. */
export interface StudyResults {
  /** The day the study ran (or, for an import, the day it ran originally), `YYYY-MM-DD`. */
  date: string;
  models: readonly StudyModel[];
}

export interface RankedModel extends StudyModel {
  /** 1 for the first in the list. */
  rank: number;
  /** Clears the profile's bar. */
  eligible: boolean;
  /** The one the wizard recommends: the first that clears the bar. */
  pick: boolean;
}

/**
 * The models Cardea can run for one provider, one row each: a model the study called on the provider's own API
 * is preferred to the same name through the gateway, since the product calls the provider directly.
 */
export function modelsOf(results: StudyResults, provider: StudyProvider): StudyModel[] {
  const byId = new Map<string, StudyModel>();
  for (const model of results.models) {
    if (model.provider !== provider) continue;
    const seen = byId.get(model.id);
    const native = model.route === provider;
    if (seen === undefined || (native && seen.route !== provider)) byId.set(model.id, model);
  }
  return [...byId.values()];
}

/** The models in the order a profile wants: those that clear its bar first, then the rest by their answers. */
export function rankModels(models: readonly StudyModel[], profileId: ProfileId = DEFAULT_PROFILE): RankedModel[] {
  const profile = PROFILES[profileId];
  const fit = models.filter((model) => clearsFloor(model, profile.floor)).sort(profile.compare);
  const rest = models
    .filter((model) => !clearsFloor(model, profile.floor))
    .sort((a, b) => answerPoints(b) - answerPoints(a) || a.waitMs - b.waitMs || a.id.localeCompare(b.id));
  return [...fit, ...rest].map((model, at) => ({
    ...model,
    rank: at + 1,
    eligible: at < fit.length,
    pick: at === 0 && fit.length > 0,
  }));
}

/** The most models the wizard lists for a provider that clear the bar. */
const MOST_LISTED = 5;
/** A provider with fewer than this many that clear it gets the best of the others after them. */
const LEAST_LISTED = 3;

export interface Suggestions {
  /** The model chosen when the operator accepts the default. */
  default: string;
  /** Short list, default first. */
  suggested: readonly string[];
}

/**
 * The short list of one provider for a profile, from a study; `fallback` when the study has no model of that
 * provider that clears the bar (or no study at all), so the wizard always has a list.
 */
export function suggestionsFrom(
  results: StudyResults | undefined,
  provider: StudyProvider,
  profile: ProfileId,
  fallback: Suggestions,
): Suggestions {
  if (results === undefined) return fallback;
  const ranked = rankModels(modelsOf(results, provider), profile);
  const pick = ranked.find((model) => model.pick);
  if (pick === undefined) return fallback;
  const fit = ranked.filter((model) => model.eligible).slice(0, MOST_LISTED);
  const rest = ranked.filter((model) => !model.eligible).slice(0, Math.max(0, LEAST_LISTED - fit.length));
  return { default: pick.id, suggested: [...fit, ...rest].map((model) => model.id) };
}

/** The pick of one provider for a profile, or undefined. */
export function pickFor(
  results: StudyResults | undefined,
  provider: StudyProvider,
  profile: ProfileId,
): RankedModel | undefined {
  if (results === undefined) return undefined;
  return rankModels(modelsOf(results, provider), profile).find((model) => model.pick);
}

const dollars = (value: number): string => (value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`);

/**
 * What the wizard prints beside a model: the score, the cost of a call and the wait. A model the study did not
 * test has none.
 */
export function describeModel(model: RankedModel, profile: ProfileId): string {
  const waits = `${(model.waitMs / 1000).toFixed(1)} s wait`;
  const score = (value: number, of: number): string => `${Number.isInteger(value) ? value : value.toFixed(1)}/${of}`;

  const price = model.costCall === null ? 'cost not known' : `${dollars(model.costCall)} a call`;
  const miss = model.eligible ? '' : ` (below the bar for a ${PROFILES[profile].title.toLowerCase()})`;
  const current = MEMORY_SCORES[model.id];
  const { own, other } = current ?? model;
  const source = current ? `memory on ${MEMORY_RULES}` : 'answers';
  const answers = `${source} ${score(other, current ? 45 : model.otherOf)} in other words, ${score(own, current ? 45 : model.ownOf)} in the same words`;
  const memory = own < 42 || other < 36 ? ' (not recommended for memory-heavy roles)' : '';
  return `${answers}; ${price}; ${waits}${miss}${memory}`;
}
