// The Google embeddings adapter (m6-embeddings): Google embedding models through the Vercel AI SDK.
import { z } from 'zod';
import { googleKeyGuide } from '../provider-guides.js';
import { embeddingsDescriptor } from './descriptor-common.js';

export const googleEmbeddingsSettingsSchema = z.strictObject({ model: z.string().trim().min(1) });

export const googleEmbeddings = embeddingsDescriptor({
  providerId: 'google',
  providerName: 'Google',
  title: 'Google',
  summary: 'Google embedding models through the Gemini API, reusing your Google API key.',
  dataDestination: 'Call passages and caller questions are sent to Google (Gemini API) to compute vectors.',
  settingsSchema: googleEmbeddingsSettingsSchema,
  keyPage: 'https://aistudio.google.com/apikey',
  keyRequired: true,
  guide: googleKeyGuide('API_KEY'),
});
