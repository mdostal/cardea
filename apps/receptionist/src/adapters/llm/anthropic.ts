// The Anthropic llm adapter (s1-llm-ai-sdk): Anthropic models through the Vercel AI SDK.
import { z } from 'zod';
import { anthropicKeyGuide } from '../provider-guides.js';
import { llmDescriptor } from './descriptor-common.js';

export const anthropicSettingsSchema = z.strictObject({ model: z.string().trim().min(1) });

export const anthropicLlm = llmDescriptor({
  providerId: 'anthropic',
  providerName: 'Anthropic',
  title: 'Anthropic',
  summary: 'Anthropic models (Claude) with your own Anthropic API key.',
  settingsSchema: anthropicSettingsSchema,
  keyPage: 'https://console.anthropic.com/settings/keys',
  keyRequired: true,
  guide: anthropicKeyGuide,
});
