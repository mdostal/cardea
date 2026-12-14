// The OpenAI-compatible embeddings adapter (m6-embeddings): covers a local Ollama or any
// endpoint that speaks the OpenAI `/v1/embeddings` API, through the Vercel AI SDK.
import { z } from 'zod';
import { baseUrlProblem } from '../llm/openai-compatible.js';
import { embeddingsDescriptor } from './descriptor-common.js';

export const openaiCompatibleEmbeddingsSettingsSchema = z.strictObject({
  model: z.string().trim().min(1),
  baseUrl: z
    .string()
    .trim()
    .superRefine((value, ctx) => {
      const problem = baseUrlProblem(value);
      if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
    }),
});

export const openaiCompatibleEmbeddings = embeddingsDescriptor({
  providerId: 'openai-compatible',
  providerName: 'OpenAI-compatible endpoint',
  title: 'OpenAI-compatible endpoint',
  summary: 'A local Ollama or any endpoint that speaks the OpenAI embeddings API.',
  dataDestination:
    'Call passages and caller questions are sent to the configured endpoint (stays on this machine for local Ollama).',
  settingsSchema: openaiCompatibleEmbeddingsSettingsSchema,
  keyRequired: false,
  leadingSteps: [
    {
      id: 'base_url',
      title: 'Endpoint address',
      help: [
        'The address of the OpenAI-compatible embeddings API, ending in its version path, for example',
        'http://localhost:11434/v1 for a local Ollama server. Use https for anything else; plain http is',
        'accepted only on this machine (localhost, 127.0.0.1, ::1).',
      ].join('\n'),
      fields: [{ name: 'baseUrl', label: 'Endpoint address', kind: 'text', required: true }],
      check: (answers) =>
        typeof answers.baseUrl === 'string' ? baseUrlProblem(answers.baseUrl.trim()) : 'Type the endpoint address.',
    },
  ],
  extraOptions: (settings) => ({ baseUrl: settings.baseUrl }),
});
