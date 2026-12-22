import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import { operations } from '../../src/operations/index.js';
import { runApprove } from '../../src/operations/interactive/approvals.js';
import { fakeFlayr, install } from '../adapters/flayr-fake.js';

it('S9.32 API and MCP queue placements and only the approved state changes', async () => {
  const { requests } = fakeFlayr();
  const { h, read } = await install();
  const installed = read();
  const image = installed?.images.find((i) => i.path === installed.manifest.expressions?.[0])?.id;
  expect(image).toBeTruthy();
  const count = requests.length;
  const deps = { home: h.home, services: h.services };
  const app = Fastify();
  const mcp = createMcpServer(operations, deps, { scope: 'full' });
  try {
    registerBearerAuth(app, { readToken: async () => 'example-token', open: [] });
    await app.register(createApiPlugin(operations, deps));
    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/character.gallery',
      headers: { authorization: 'Bearer example-token' },
      payload: { slug: 'studio', image },
    });
    expect(preview.json().data.preview).toMatch(/^data:image\/png;base64,/);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/character.place',
      headers: { authorization: 'Bearer example-token' },
      payload: { slug: 'studio', state: 'pleased', image },
    });
    expect(response.statusCode).toBe(202);
    const pending = response.json().data.pending_approval.id;
    const res = await mcp.callTool('character.place', { slug: 'studio', state: 'sorry', image });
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
          expect(shown).toContain('pleased');
          expect(read()?.manifest.states.pleased).toBeUndefined();
          return /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '';
        },
      },
    );
    expect(read()?.manifest.states.pleased).toBe(read()?.manifest.expressions?.[0]);
    expect(read()?.manifest.states.sorry).toBeUndefined();
    expect(read()?.fallbacks).not.toContain('pleased');
  } finally {
    await app.close();
    await mcp.close();
  }
});
