// Suggested embedding models per provider (m6-embeddings). The first entry is the default.
export type EmbeddingsProviderId = 'google' | 'openai' | 'openai-compatible';

export interface EmbeddingsModelSuggestions {
  readonly default: string;
  readonly suggested: readonly string[];
}

export const EMBEDDINGS_MODEL_SUGGESTIONS: Readonly<Record<EmbeddingsProviderId, EmbeddingsModelSuggestions>> =
  Object.freeze({
    google: {
      default: 'text-embedding-004',
      suggested: ['text-embedding-004', 'gemini-embedding-001'],
    },
    openai: {
      default: 'text-embedding-3-small',
      suggested: ['text-embedding-3-small', 'text-embedding-3-large'],
    },
    'openai-compatible': {
      default: 'nomic-embed-text',
      suggested: ['nomic-embed-text', 'mxbai-embed-large'],
    },
  });
