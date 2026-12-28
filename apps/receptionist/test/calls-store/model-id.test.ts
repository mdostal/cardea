// PANT-2604: a stored call names the model that answered (e.g. `llm.google/gemini-3.5-flash`), not
// only the adapter id (`llm.google`), across `cardea calls list`, the API/MCP `calls.list` output,
// and the event stream's `session.started` data.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { googleLlm } from '../../src/adapters/index.js';
import { llmOverModel } from '../../src/adapters/llm/ai-sdk.js';
import { googleSettingsSchema } from '../../src/adapters/llm/google.js';
import { readOperatorToken } from '../../src/home/token.js';
import { fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { mockModel } from '../support/mock-model.js';

let closeInstall: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeInstall?.();
  closeInstall = undefined;
});

describe('stored call model_id (PANT-2604)', () => {
  it('records adapter/model for a stored llm.google receptionist with gemini-3.5-flash', async () => {
    const modelName = 'gemini-3.5-flash';
    const fakeGoogle = {
      ...googleLlm,
      create: async (_scope: unknown, settings: unknown) => {
        const { model } = googleSettingsSchema.parse(settings);
        return llmOverModel(
          'google',
          model,
          mockModel(JSON.stringify({ say: 'Thank you, Riley.', action: null }), model),
        );
      },
    };

    const h = fakeInstall({ publicListener: false, adapters: [fakeGoogle] });
    closeInstall = () => h.close();

    const answers = h.answersFile({
      ...NO_PHONE,
      'adapters.llm': 'llm.google',
      'llm.openai.model': undefined,
      'llm.openai.API_KEY_FILE': undefined,
      'llm.google.model': 'other',
      'llm.google.model_other': modelName,
      'llm.google.API_KEY_FILE': join(h.scratch, 'model.key'),
    });
    expect((await h.run(['init', '--answers', answers])).err).toBe('');
    expect((await h.run(['start'])).err).toBe('');

    const running = h.started[0];
    const headers = {
      authorization: `Bearer ${readOperatorToken(h.home).reveal()}`,
      'content-type': 'application/json',
    };
    const api = async (name: string, input: object) => {
      const response = await fetch(`${running?.operatorUrl}/api/v1/operations/${name}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
      const body = (await response.json()) as { data: Record<string, unknown> };
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body.data;
    };

    const { session_id } = await api('talk.start', { slug: SLUG });
    await api('talk.say', { session_id, text: 'Hello, this is Riley Sample.' });
    await api('talk.end', { session_id });

    // API / MCP `calls.list` output
    const listed = (await api('calls.list', { slug: SLUG })).calls as { id: string; model_id: string }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.model_id).toBe('llm.google/gemini-3.5-flash');

    // `cardea calls list` CLI output
    const cli = await h.run(['calls', 'list', SLUG, '--json']);
    expect(cli.err).toBe('');
    const cliCalls = JSON.parse(cli.out).calls as { id: string; model_id: string }[];
    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0]?.model_id).toBe('llm.google/gemini-3.5-flash');

    // Event stream's `session.started` data
    const eventsCli = await h.run(['calls', 'events', SLUG, session_id as string, '--json']);
    expect(eventsCli.err).toBe('');
    const events = JSON.parse(eventsCli.out).events as { type: string; data: { modelId?: string } }[];
    expect(events[0]?.type).toBe('session.started');
    expect(events[0]?.data.modelId).toBe('llm.google/gemini-3.5-flash');
  });
});
