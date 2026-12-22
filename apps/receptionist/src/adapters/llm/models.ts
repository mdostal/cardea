// Suggested models per provider (s1-llm-ai-sdk, D16). The wizard offers these with the default first; the operator can
// type any other model name.
//
// The lists come from the model study (PANT-2911): `npm run model-study` tests models on Cardea's own memory test and
// writes docs/research/model-study/latest/, and the copy that ships with the build is `model-study/snapshot.ts`.
// The wizard ranks each provider's models for a profile (a fast receptionist by default), puts the ones that clear the
// profile's bar first and marks the pick. The static lists below are the fallback for a provider the study has no
// model for, or no study at all. Their names were checked on 2026-12-12 against the model ids listed by the pinned
// provider packages (@ai-sdk/openai 4.0.134, @ai-sdk/anthropic 4.0.120, @ai-sdk/google 4.0.139). The OpenAI-compatible
// names are examples of local models that answer without thinking first (PANT-2428).
import { DEFAULT_PROFILE, type ProfileId } from './model-study/profiles.js';
import { type StudyResults, type Suggestions, suggestionsFrom } from './model-study/ranking.js';
import { STUDY_SNAPSHOT } from './model-study/snapshot.js';

export type LlmProviderId = 'openai' | 'anthropic' | 'google' | 'openai-compatible';

export type ModelSuggestions = Suggestions;

/** What the wizard offers when the study has no model of a provider that clears the profile's bar. */
export const FALLBACK_SUGGESTIONS: Readonly<Record<LlmProviderId, ModelSuggestions>> = Object.freeze({
  openai: { default: 'gpt-5.4-mini', suggested: ['gpt-5.4-mini', 'gpt-6-luna', 'gpt-5.4-nano', 'gpt-5.5'] },
  anthropic: { default: 'claude-haiku-5-5', suggested: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  google: { default: 'gemini-3.5-flash', suggested: ['gemini-3.5-flash', 'gemini-3.5-flash-lite'] },
  'openai-compatible': { default: 'llama3.2', suggested: ['llama3.2', 'qwen2.5', 'mistral'] },
});

/**
 * The short list of one provider for a profile, from a study (the one that ships, unless one is given; `null` means
 * no study at all); the static list when there is no study or none of the provider's models in it clears the bar.
 */
export function suggestionsFor(
  providerId: LlmProviderId,
  study: StudyResults | null = STUDY_SNAPSHOT,
  profile: ProfileId = DEFAULT_PROFILE,
): ModelSuggestions {
  const fallback = FALLBACK_SUGGESTIONS[providerId];
  return providerId === 'openai-compatible'
    ? fallback
    : suggestionsFrom(study ?? undefined, providerId, profile, fallback);
}

export const MODEL_SUGGESTIONS: Readonly<Record<LlmProviderId, ModelSuggestions>> = Object.freeze({
  openai: suggestionsFor('openai'),
  anthropic: suggestionsFor('anthropic'),
  google: suggestionsFor('google'),
  'openai-compatible': suggestionsFor('openai-compatible'),
});
