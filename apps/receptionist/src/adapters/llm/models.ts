// Suggested models per provider (s1-llm-ai-sdk, D16). The wizard offers these
// with the default first; the operator can type any other model name.
//
// VERIFY AT BUILD TIME: model names change often. These were checked on
// 2026-12-12 against the model ids listed by the pinned provider packages
// (@ai-sdk/openai 4.0.134, @ai-sdk/anthropic 4.0.120, @ai-sdk/google 4.0.139).
// A receptionist answers live calls, so the default is each provider's fast,
// low-cost tier. The OpenAI-compatible names are examples of local models
// that answer without thinking first (PANT-2428). gpt-6-luna was added after a
// test on whole conversations on 2026-12-14 (PANT-2585).

export type LlmProviderId = 'openai' | 'anthropic' | 'google' | 'openai-compatible';

export interface ModelSuggestions {
  /** The model chosen when the operator accepts the default. */
  default: string;
  /** Short list, default first. */
  suggested: readonly string[];
}

export const MODEL_SUGGESTIONS: Readonly<Record<LlmProviderId, ModelSuggestions>> = Object.freeze({
  openai: { default: 'gpt-5.4-mini', suggested: ['gpt-5.4-mini', 'gpt-6-luna', 'gpt-5.4-nano', 'gpt-5.5'] },
  anthropic: { default: 'claude-haiku-5-5', suggested: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  google: {
    default: 'gemini-3.5-flash',
    suggested: ['gemini-3.5-flash', 'gemini-3.5-flash-lite'],
  },
  'openai-compatible': { default: 'llama3.2', suggested: ['llama3.2', 'qwen2.5', 'mistral'] },
});
