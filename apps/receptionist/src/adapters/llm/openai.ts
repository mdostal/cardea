// The OpenAI llm adapter (s1-llm-ai-sdk): OpenAI models through the Vercel AI SDK.
import { z } from 'zod';
import { openaiKeyGuide } from '../provider-guides.js';
import { llmDescriptor } from './descriptor-common.js';

export const openaiSettingsSchema = z.strictObject({ model: z.string().trim().min(1) });

export const openaiLlm = llmDescriptor({
  providerId: 'openai',
  providerName: 'OpenAI',
  title: 'OpenAI',
  summary: 'OpenAI models (GPT) with your own OpenAI API key.',
  settingsSchema: openaiSettingsSchema,
  keyPage: 'https://platform.openai.com/api-keys',
  keyRequired: true,
  guide: openaiKeyGuide('API_KEY'),
});
