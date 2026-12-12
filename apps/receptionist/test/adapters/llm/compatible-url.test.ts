import { describe, expect, it } from 'vitest';
import {
  BASE_URL_CREDENTIALS_RULE,
  BASE_URL_RULE,
  openaiCompatibleLlm,
  openaiCompatibleSettingsSchema,
} from '../../../src/adapters/llm/openai-compatible.js';

const settings = (baseUrl: string) => ({ model: 'llama3.2', baseUrl });

/** The messages the settings schema gives for `baseUrl`, or `[]` when it is accepted. */
function problems(baseUrl: string): string[] {
  const result = openaiCompatibleSettingsSchema.safeParse(settings(baseUrl));
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

const addressStep = openaiCompatibleLlm.wizardSteps.find((step) => step.id === 'base_url');

describe('OpenAI-compatible endpoint address', () => {
  it('https or loopback http only', () => {
    expect(problems('http://example.com')).toEqual([BASE_URL_RULE]);
    expect(problems('https://user:pass@llm.example.com/v1')).toEqual([BASE_URL_CREDENTIALS_RULE]);
    expect(problems('http://127.0.0.1:11434/v1')).toEqual([]);

    // The rule is named, so the operator knows what to change.
    expect(BASE_URL_RULE).toMatch(/https/);
    expect(BASE_URL_RULE).toMatch(/loopback/);
    expect(BASE_URL_CREDENTIALS_RULE).toMatch(/user name or password/);

    // The wizard's address step checks the same rule before anything is saved.
    expect(addressStep?.check?.({ baseUrl: 'http://example.com' })).toBe(BASE_URL_RULE);
    expect(addressStep?.check?.({ baseUrl: 'http://127.0.0.1:11434/v1' })).toBeUndefined();
  });

  it.each([
    'https://llm.example.com/v1',
    'http://localhost:11434/v1',
    'http://127.0.0.2:8080/v1',
    'http://[::1]:11434/v1',
  ])('accepts %s', (baseUrl) => {
    expect(problems(baseUrl)).toEqual([]);
  });

  it.each([
    'http://llm.example.com/v1',
    'http://localhost.example.com/v1',
    'http://127.0.0.1.example.com/v1',
    'ftp://llm.example.com/v1',
    'file:///etc/hosts',
    'not a url',
    'https://user@llm.example.com/v1',
  ])('rejects %s', (baseUrl) => {
    expect(problems(baseUrl)).not.toEqual([]);
  });
});
