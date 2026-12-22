import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import { operations } from '../../src/operations/index.js';
import { runApprove } from '../../src/operations/interactive/approvals.js';
import { fakeFlayr, install } from './flayr-fake.js';

it('S9.14 previews voice changes and applies only the reviewed content', async () => {
  const { bible } = fakeFlayr();
  const { read, preview, apply } = await install();
  bible.voice.gatewayVoice = 'second';
  await expect(apply()).rejects.toThrow(/Preview/);
  expect(await preview()).toMatch(/voice.*first.*second/);
  expect(read()?.manifest.voice?.voice).toBe('first');
  bible.voice.gatewayVoice = 'third';
  await expect(apply()).rejects.toThrow(/since preview/);
  expect(read()?.manifest.voice?.voice).toBe('first');
  await preview();
  expect(await apply()).toMatchObject({ changed: ['voice'] });
  expect(read()?.manifest.voice?.voice).toBe('third');
});

it('S9.14 API and MCP queue refresh without a download until a person approves', async () => {
  const { bible, requests } = fakeFlayr();
  const { h, read } = await install();
  bible.voice.gatewayVoice = 'reviewed';
  const count = requests.length;
  const deps = { home: h.home, services: h.services };
  const app = Fastify();
  const mcp = createMcpServer(operations, deps, { scope: 'full' });
  try {
    registerBearerAuth(app, { readToken: async () => 'example-token', open: [] });
    await app.register(createApiPlugin(operations, deps));
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/character.refresh',
      headers: { authorization: 'Bearer example-token' },
      payload: { slug: 'studio' },
    });
    expect(response.statusCode).toBe(202);
    const pending = response.json().data.pending_approval.id;
    const res = await mcp.callTool('character.refresh', { slug: 'studio' });
    expect(JSON.parse(res.content[0]?.text ?? '{}').data.pending_approval.id).toBeTypeOf('string');
    expect(requests).toHaveLength(count);
    let shown = '';
    await runApprove(
      pending,
      { home: h.home },
      {
        registry: operations,
        services: h.services,
        env: {},
        isTerminal: true,
        stdout: (text) => {
          shown += text;
        },
        stderr: () => {},
        setExitCode: () => {},
        ask: async (question) => {
          expect(shown).toMatch(/voice.*first.*reviewed/);
          expect(read()?.manifest.voice?.voice).toBe('first');
          return /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '';
        },
      },
    );
    expect(read()?.manifest.voice?.voice).toBe('reviewed');
  } finally {
    await app.close();
    await mcp.close();
  }
});
