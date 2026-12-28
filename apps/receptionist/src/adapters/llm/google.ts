// The Google llm adapter (s1-llm-ai-sdk): Google models through the Vercel AI SDK.
import { z } from 'zod';
import { googleKeyGuide } from '../provider-guides.js';
import { llmDescriptor } from './descriptor-common.js';

export const googleSettingsSchema = z.strictObject({ model: z.string().trim().min(1) });

export const googleLlm = llmDescriptor({
  providerId: 'google',
  providerName: 'Google',
  title: 'Google',
  summary: 'Google models (Gemini) through the Gemini API with your own key from Google AI Studio.',
  settingsSchema: googleSettingsSchema,
  keyPage: 'https://aistudio.google.com/apikey',
  keyRequired: true,
  guide: googleKeyGuide('API_KEY'),
});
