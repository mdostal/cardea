import { expect, it } from 'vitest';
import { z } from 'zod';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer, operatorRoutes } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';

const headers = bearer(TOKEN);
const home = 'fixture' as HomePath;
// `init` and `calls.recording.fetch` are terminal-only (`surfaces.api: false`) and have no route.
const paths = operations.operations
  .filter((op) => op.surfaces.api)
  .map((op) => `/api/v1/operations/${op.name}`)
  .sort();

function server(registry = operations) {
  const listReceptionists = async () => RECEPTIONISTS;
  const services = { receptionistStatus: listReceptionists } as unknown as OperationServices;
  return track(
    createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists },
      control: createApiPlugin(registry, { home, services }),
    }),
  );
}

it('every operation has a validated route', async () => {
  const app = server();
  await app.ready();
  expect(
    operatorRoutes(app)
      .filter((r) => r.method === 'POST')
      .map((r) => r.url)
      .sort(),
  ).toEqual(paths);
  for (const url of paths) {
    const res = await app.inject({ method: 'POST', url, headers, payload: ['outside text'] });
    expect(res.statusCode, url).toBe(400);
    expect(res.json().error.code).toBe('invalid_input');
    expect(res.body).not.toContain('outside text');
  }
  const status = await app.inject({ method: 'POST', url: '/api/v1/operations/status.get', headers, payload: {} });
  expect(status.json()).toEqual({
    data: {
      receptionists: RECEPTIONISTS.map(({ brand: _brand, ...rest }) => rest),
    },
    untrusted: Object.fromEntries(
      RECEPTIONISTS.map((r, i) => [
        `receptionists[${i}].brand`,
        { text: r.brand, source: 'operator', truncated: false },
      ]),
    ),
  });
  expect((await app.inject({ url: '/api/v1/status', headers })).json()).toEqual({ receptionists: RECEPTIONISTS });
});

it('openapi document lists exactly the api operations', async () => {
  const app = server();
  const url = '/api/v1/openapi.json';
  for (const path of [url, '/api/v1/operations/status.get']) {
    const res = await app.inject({ method: path === url ? 'GET' : 'POST', url: path });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthorized');
  }
  const res = await app.inject({ url, headers });
  expect(res.statusCode, res.body).toBe(200);
  const doc = res.json();
  expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' });
  expect(doc.security).toEqual([{ bearerAuth: [] }]);
  expect(Object.keys(doc.paths).sort()).toEqual(paths);
  for (const path of paths) {
    const post = doc.paths[path].post;
    expect(post.operationId).toBe(path.split('/').pop());
    expect(post.requestBody.content['application/json'].schema).toBeDefined();
    expect(post.responses['200'].content['application/json'].schema).toBeDefined();
  }
});

it('uses the authenticated API context, rejects invalid output and hides excluded routes', async () => {
  const probe = {
    name: 'probe',
    description: 'Probe',
    input: z.strictObject({}),
    output: z.strictObject({ ok: z.boolean() }),
    scopes: ['read'] as const,
    mutates: false,
    surfaces: { cli: true, api: true, mcp: true },
    handler: async () => ({ ok: 'outside text' }),
  };
  const app = server(
    createOperationRegistry([
      probe,
      { ...probe, name: 'hidden', surfaces: { ...probe.surfaces, api: false } },
      {
        ...probe,
        name: 'context',
        handler: async (ctx) => ({ ok: ctx.actor === 'operator' && ctx.via === 'api' && ctx.home === home }),
      },
    ]),
  );
  const post = (name: string) =>
    app.inject({ method: 'POST', url: `/api/v1/operations/${name}`, headers, payload: {} });
  expect((await post('context')).json()).toEqual({ data: { ok: true }, untrusted: {} });
  const invalid = await post('probe');
  expect(invalid.statusCode).toBeGreaterThanOrEqual(400);
  expect(invalid.body).not.toContain('outside text');
  expect(EXCLUSIONS.map((e) => e.name)).toEqual([
    'outgoing.settle',
    'room_sound.upload',
    'dm.intake',
    'desk.intake',
    'desk.screen.resolve',
    'init',
    'setup.prepare',
    'start',
    'mcp',
    'token show',
    'secret entry',
    'approve',
    'operator phone',
    'ask-again',
    'talk --vouched',
    'calls.live.say',
    'calls.live.take',
    'calls.live.forward',
    'calls.recording.start',
    'drive.connect',
    'calls.recording.fetch',
    'calls.live.camera',
    'calls.live.voice',
    'calls.live.room',
    'characters.model',
    'receptionist.release',
    'meetings.admit',
    'meetings.decline',
    'meetings.intro.approve',
    'meetings.companion.reply.ask',
    'meetings.companion.reply.say',
    'meetings.companion.room_line.approve',
    'meetings.capture.start',
    'meetings.leave',
    'meetings.yours.unsend',
    'meetings.open',
    'character.flayr.link',
    'screen.note.add',
    'screen.note.edit',
    'screen.note.delete',
    'screen.note.pin',
    'screen.ask',
    'screen.lookup',
  ]);
  for (const name of ['hidden', 'unknown', ...EXCLUSIONS.map((e) => encodeURIComponent(e.name))]) {
    const res = await post(name);
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('unsupported_surface');
  }
});
