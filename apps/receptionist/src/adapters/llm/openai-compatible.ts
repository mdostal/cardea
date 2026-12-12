// The OpenAI-compatible llm adapter (s1-llm-ai-sdk, D24): a local model
// server or any endpoint that speaks the OpenAI chat completions API, through
// the Vercel AI SDK. The key is optional; most local servers need none.
import { z } from 'zod';
import { llmDescriptor } from './descriptor-common.js';

export const BASE_URL_RULE = 'baseUrl must use https, or http only on a loopback host (localhost, 127.0.0.1, ::1)';
export const BASE_URL_CREDENTIALS_RULE =
  'baseUrl must not carry a user name or password; enter the key in the API key step';

function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Why `value` is not a usable endpoint address, or `undefined` when it is. */
export function baseUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `baseUrl is not a valid URL; ${BASE_URL_RULE}`;
  }
  if (url.username !== '' || url.password !== '') return BASE_URL_CREDENTIALS_RULE;
  if (url.protocol === 'https:') return undefined;
  if (url.protocol === 'http:' && isLoopback(url.hostname)) return undefined;
  return BASE_URL_RULE;
}

export const openaiCompatibleSettingsSchema = z.strictObject({
  model: z.string().trim().min(1),
  baseUrl: z
    .string()
    .trim()
    .superRefine((value, ctx) => {
      const problem = baseUrlProblem(value);
      if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
    }),
});

export const openaiCompatibleLlm = llmDescriptor({
  providerId: 'openai-compatible',
  providerName: 'OpenAI-compatible endpoint',
  title: 'OpenAI-compatible endpoint',
  summary: 'A local model server or any endpoint that speaks the OpenAI chat completions API.',
  settingsSchema: openaiCompatibleSettingsSchema,
  keyRequired: false,
  leadingSteps: [
    {
      id: 'base_url',
      title: 'Endpoint address',
      help: [
        'The address of the OpenAI-compatible API, ending in its version path, for example',
        'http://localhost:11434/v1 for a model server on this machine. Use https for anything else;',
        'plain http is accepted only on this machine (localhost, 127.0.0.1, ::1). The server must support',
        'JSON-schema structured output (response_format json_schema).',
      ].join('\n'),
      fields: [{ name: 'baseUrl', label: 'Endpoint address', kind: 'text', required: true }],
      check: (answers) =>
        typeof answers.baseUrl === 'string' ? baseUrlProblem(answers.baseUrl.trim()) : 'Type the endpoint address.',
    },
  ],
  extraOptions: (settings) => ({ baseUrl: settings.baseUrl }),
});
