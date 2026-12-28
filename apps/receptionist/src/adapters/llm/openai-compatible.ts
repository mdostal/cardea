// The OpenAI-compatible llm adapter (s1-llm-ai-sdk, D24): a local model
// server or any endpoint that speaks the OpenAI chat completions API, through
// the Vercel AI SDK. The key is optional; most local servers need none.
import { z } from 'zod';
import { llmDescriptor } from './descriptor-common.js';
import { isLoopback } from './loopback.js';

export const BASE_URL_RULE = 'baseUrl must use https, or http only on a loopback host (localhost, 127.0.0.1, ::1)';
export const BASE_URL_CREDENTIALS_RULE =
  'baseUrl must not carry a user name or password; enter the key in the API key step';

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

/** An endpoint address under the rules above; the local speech server uses the same one (PANT-3460). */
export const baseUrlSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const problem = baseUrlProblem(value);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
  });

/** The base address step's check, shared by every step that asks for a server address. */
export const baseUrlCheck = (value: unknown, missing: string): string | undefined =>
  typeof value === 'string' ? baseUrlProblem(value.trim()) : missing;

export const openaiCompatibleSettingsSchema = z.strictObject({
  model: z.string().trim().min(1),
  baseUrl: baseUrlSchema,
});

export const openaiCompatibleLlm = llmDescriptor({
  providerId: 'openai-compatible',
  providerName: 'Model server',
  title: 'OpenAI-compatible endpoint',
  summary: 'A local model server or any endpoint that speaks the OpenAI chat completions API.',
  settingsSchema: openaiCompatibleSettingsSchema,
  keyRequired: false,
  leadingSteps: [
    {
      id: 'base_url',
      title: 'Where does your model answer?',
      help: [
        'Type the address of your model server. For Ollama on this computer, keep http://localhost:11434/v1.',
        'A server on another computer needs an address that starts with https.',
        'Ollama works as it is. Another server must offer the same calls as OpenAI, with JSON schema replies.',
      ].join('\n'),
      fields: [{ name: 'baseUrl', label: 'Address of the model server', kind: 'text', required: true }],
      check: (answers) => baseUrlCheck(answers.baseUrl, 'Type the address of the model server.'),
    },
  ],
  extraOptions: (settings) => ({ baseUrl: settings.baseUrl }),
});
