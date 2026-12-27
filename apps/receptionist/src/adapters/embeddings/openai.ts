// The OpenAI embeddings adapter (m6-embeddings): OpenAI embedding models through the Vercel AI SDK.
import { z } from 'zod';
import { openaiKeyGuide } from '../provider-guides.js';
import { embeddingsDescriptor } from './descriptor-common.js';

export const openaiEmbeddingsSettingsSchema = z.strictObject({ model: z.string().trim().min(1) });

export const openaiEmbeddings = embeddingsDescriptor({
  providerId: 'openai',
  providerName: 'OpenAI',
  title: 'OpenAI',
  summary: 'OpenAI embedding models with your own OpenAI API key.',
  dataDestination: 'Call passages and caller questions are sent to OpenAI to compute vectors.',
  settingsSchema: openaiEmbeddingsSettingsSchema,
  keyPage: 'https://platform.openai.com/api-keys',
  keyRequired: true,
  guide: openaiKeyGuide('API_KEY'),
});
