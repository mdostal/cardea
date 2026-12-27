// S11.11 (s11-where-it-runs, D41, D27): moving a receptionist to the operator's own server is asked
// for over the operator API or MCP, and only a pending approval comes of it. Nothing runs on the
// server or here until a person approves at the terminal. Every "where" operation is on all three
// surfaces, and none of them is excused from the parity test.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { SERVER, whereHome } from '../settings/where-harness.js';
import { onCleanup } from '../store/fixtures.js';
import { plainAnswers, request } from '../wizard/setup-support.js';

const WHERE = [
  'where.show',
  'where.service.install',
  'where.service.remove',
  'where.move',
  'where.receive',
  'where.pack',
  'where.unpack',
  'where.answer',
  'where.model.check',
];

/** A home with one receptionist, its operator API and its MCP server, over the fake hosts. */
async function surfaces() {
  const h = whereHome();
  await h.services.initInstance(h.home, request(plainAnswers('studio')));
  const deps = { home: h.home, services: h.services };
  const approvals = createTerminalApprovals({ ...deps, ops: operations });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { ...deps, approvals }),
  });
  await app.ready();
  onCleanup(() => app.close());
  const mcp = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
  onCleanup(() => mcp.close());
  const api = async (name: string, payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  return { h, approvals, api, mcp };
}

describe('S11.11 a move asked for over the API or MCP', () => {
  it.each(['api', 'mcp'] as const)('over %s creates only a pending approval', async (surface) => {
    const { h, approvals, api, mcp } = await surfaces();
    const before = h.local.calls.length;
    const input = { slug: 'studio', host: SERVER };

    const body =
      surface === 'api'
        ? await api('where.move', input).then((res) => {
            expect(res.status).toBe(202);
            return res.body;
          })
        : JSON.parse((await mcp.callTool('where.move', input)).content[0]?.text ?? '{}');
    const { id } = body.data.pending_approval;
    expect(await approvals.list()).toMatchObject([
      {
        id,
        operation: 'where.move',
        summary: expect.stringContaining(`Move Example Studio to the computer ${SERVER}`),
      },
    ]);

    // Nothing reached the server, and nothing ran here beyond what setup did before the call.
    expect(h.remote.calls).toEqual([]);
    expect(h.local.calls.length).toBe(before);
    expect((await h.rows()).map(({ slug }) => slug)).toEqual(['studio']);

    // A confirmation does not stand in for the person: the field is refused and nothing runs.
    const confirmed = await api('where.move', { ...input, confirmed: true });
    expect(confirmed.status).toBe(400);
    expect(h.remote.calls).toEqual([]);
    expect(await approvals.list()).toHaveLength(1);
  });

  it('a settings copy arriving on a server waits the same way', async () => {
    const { h, approvals, api, mcp } = await surfaces();
    const input = { from: `${h.home}/incoming/studio` };
    const asked = await api('where.receive', input);
    expect(asked.status).toBe(202);
    const viaMcp = JSON.parse((await mcp.callTool('where.receive', input)).content[0]?.text ?? '{}');
    expect(viaMcp.data.pending_approval.id).toBe(asked.body.data.pending_approval.id);
    expect((await approvals.list()).map(({ operation }) => operation)).toEqual(['where.receive']);
  });

  it('every "where" operation is on the CLI, the API and MCP, with no exclusion', () => {
    for (const name of WHERE) {
      const op = operations.get(name);
      expect(op?.surfaces, name).toEqual({ cli: true, api: true, mcp: true });
    }
    expect(operations.get('where.move')).toMatchObject({ class: 'approval_required', scopes: ['admin'] });
    expect(operations.get('where.receive')).toMatchObject({ class: 'approval_required', scopes: ['admin'] });
    const excused = [...EXCLUSIONS.map(({ name }) => name), ...COMMAND_EXCLUSIONS.map(({ command }) => command)];
    expect(excused.filter((name) => String(name).startsWith('where'))).toEqual([]);
  });
});

it.each(['api', 'mcp'])('host purchases and termination over %s only queue terminal approvals', async (surface) => {
  const { h, api, mcp, approvals } = await surfaces();
  const target = { service: 'vps-test.vps.ovh.us' };
  for (const [name, input] of [
    ['host.rent', { slug: 'studio', monthlyUsd: '10.00', address: 'calls.example.org' }],
    ['host.release', target],
  ] as const) {
    const result =
      surface === 'api'
        ? (await api(name, input)).body
        : JSON.parse((await mcp.callTool(name, input)).content[0]?.text ?? '{}');
    expect(result.data.pending_approval.id).toBeTruthy();
  }
  expect((await approvals.list()).map((p) => p.operation).sort()).toEqual(['host.release', 'host.rent']);
  expect(h.remote.calls).toEqual([]);
  expect((await api('host.release', { ...target, ovhAccessToken: 'sample' })).status).toBe(400);
});
