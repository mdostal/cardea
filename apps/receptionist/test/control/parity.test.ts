// B6b.15, B6b.29 (f6b-parity-docs): keeps the operations registry, CLI command table,
// operator API routes and MCP tool list (at scope `full`) in step, and enforces exact
// per-surface exclusion reasons.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createProgram } from '../../src/cli/program.js';
import { cliWiring } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { EXCLUSIONS, type SurfaceExclusion } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { CHARACTER_MODEL_ROUTE, characterModelMount } from '../../src/http/character-model.js';
import { LIVE_CAMERA_ROUTE, LIVE_ROOM_ROUTE, LIVE_VOICE_ROUTE, liveMediaMount } from '../../src/http/live-media.js';
import { createOperatorServer, operatorRoutes } from '../../src/http/operator.js';
import { operationOf, operationsOf } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { ServiceOnlyError } from '../../src/operations/registry.js';
import type { Operation } from '../../src/operations/types.js';
import { captureLogger } from '../http/support.js';
import { neverRunsHere, scratchHome, stubbedServices } from './every-surface-runs.js';

const TOKEN = 'parity-test-token-placeholder';

/**
 * Literal copy of the expected exclusion list (not imported from `src/control/exclusions.ts`).
 * Any addition to `EXCLUSIONS` fails this test until this constant and its per-surface reasons
 * are updated in the same reviewed PR (B6b.15).
 */
const EXPECTED_EXCLUSIONS = [
  // PANT-4293: the page sends a recording as bytes; the CLI and MCP name a file with room_sound.add.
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
  // PANT-3665: the operator's own number and code are typed by a signed-in person, on the page only (D141).
  'operator phone',
  // PANT-3542: asking again for a request that ran out is for a person at the terminal only (D41).
  'ask-again',
  // PANT-3005: a terminal flag of `cardea talk`, which vouches for a typed caller; no operation takes it.
  'talk --vouched',
  'calls.live.say',
  'calls.live.take',
  'calls.live.forward',
  'calls.recording.start',
  'drive.connect',
  'calls.recording.fetch',
  // PANT-3421: the 3D model file is a route of the operator listener, on no surface.
  // s20-camera-mirror: the live camera is a route of the operator listener, on no surface.
  'calls.live.camera',
  // s20-voice-listen: the live voice is a route of the operator listener, on no surface.
  'calls.live.voice',
  // s20-room-picture: the room picture is a route beside it, on no surface.
  'calls.live.room',
  // PANT-3421: the character model is a route of the operator listener for the live face, on no surface.
  'characters.model',
  'receptionist.release',
  'meetings.admit',
  'meetings.decline',
  'meetings.intro.approve',
  // s18-operator-replies: words in the room are the operator's; an MCP client is not offered ask or say.
  'meetings.companion.reply.ask',
  'meetings.companion.reply.say',
  'meetings.companion.room_line.approve',
  'meetings.capture.start',
  'meetings.leave',
  'meetings.yours.unsend',
  'meetings.open',
  // s20-flayr-link: a person starts a Flayr link at the terminal or in the browser; never the API or MCP.
  'character.flayr.link',
  // s24-own-notes: an own note is the operator's word on the call record; an MCP client never writes one.
  'screen.note.add',
  'screen.note.edit',
  'screen.note.delete',
  'screen.note.pin',
  // s24-ask-cardea: asking Cardea on the call is the operator's own, on the CLI and the API; never MCP.
  'screen.ask',
  // s24-research: a lookup sends a request out of the install on the operator's press; never MCP.
  'screen.lookup',
] as const;

const BUILTIN_CLI_COMMANDS = new Set(['version']);

function collectCliCommands(command: Command, path: string[] = []): Array<{ path: string; command: Command }> {
  if (command.commands.length === 0) {
    return path.length === 0 ? [] : [{ path: path.join(' '), command }];
  }
  const children = command.commands.flatMap((sub) => collectCliCommands(sub, [...path, sub.name()]));
  return operationOf(command) ? [{ path: path.join(' '), command }, ...children] : children;
}

function buildStubProgram(): Command {
  return createProgram({
    registry: operations,
    services: {} as never,
    env: {},
    stdout: () => undefined,
    stderr: () => undefined,
    setExitCode: () => undefined,
  });
}

function findUnmappedCliCommands(program: Command): string[] {
  const excludedCli = new Set(COMMAND_EXCLUSIONS.map((e) => e.command));
  const problems: string[] = [];
  for (const { path, command } of collectCliCommands(program)) {
    if (BUILTIN_CLI_COMMANDS.has(path) || excludedCli.has(path)) continue;
    const opName = operationOf(command);
    if (opName === undefined) {
      problems.push(`CLI command "${path}" is not an operation and is not excluded`);
    } else if (operations.get(opName) === undefined) {
      problems.push(`CLI command "${path}" wraps unregistered operation "${opName}"`);
    }
  }
  return problems;
}

function isExcludedFrom(
  exclusions: readonly SurfaceExclusion[],
  name: string,
  surface: 'cli' | 'api' | 'mcp',
): boolean {
  return exclusions.some((e) => e.name === name && !e[surface]);
}

describe('R0.18 control surface parity (B6b.15, B6b.29)', () => {
  it('every operation is on cli, api and mcp or excluded', async () => {
    const program = buildStubProgram();
    const cliOpNames = new Set(collectCliCommands(program).flatMap(({ command }) => operationsOf(command)));

    const stubHome = join(tmpdir(), 'cardea-parity-stub') as HomePath;
    const apiOpNames = new Set<string>();
    const server = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: stubHome, services: {} as never }),
    });
    server.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      if (methods.includes('POST') && route.url.startsWith('/api/v1/operations/')) {
        apiOpNames.add(route.url.slice('/api/v1/operations/'.length));
      }
    });
    await server.ready();

    const mcp = createMcpServer(operations, { home: stubHome, services: {} as never }, { scope: 'full' });
    const mcpOpNames = new Set(mcp.operations.map((op) => op.name));

    try {
      const gaps: string[] = [];
      for (const op of operations.operations) {
        const onCli = cliOpNames.has(op.name);
        const onApi = apiOpNames.has(op.name);
        const onMcp = mcpOpNames.has(op.name);

        if (!onCli && op.surfaces.cli && !isExcludedFrom(EXCLUSIONS, op.name, 'cli')) {
          gaps.push(`${op.name}: missing from CLI and not excluded`);
        }
        if (!onApi && op.surfaces.api && !isExcludedFrom(EXCLUSIONS, op.name, 'api')) {
          gaps.push(`${op.name}: missing from API and not excluded`);
        }
        if (!onMcp && op.surfaces.mcp && !isExcludedFrom(EXCLUSIONS, op.name, 'mcp')) {
          gaps.push(`${op.name}: missing from MCP (scope full) and not excluded`);
        }
      }

      expect(gaps).toEqual([]);
      expect(findUnmappedCliCommands(program)).toEqual([]);

      // Prove a CLI command that is neither an operation nor excluded fails the parity check.
      const rogueProgram = buildStubProgram();
      rogueProgram.command('rogue-unregistered').action(() => undefined);
      expect(findUnmappedCliCommands(rogueProgram)).toEqual([
        'CLI command "rogue-unregistered" is not an operation and is not excluded',
      ]);
    } finally {
      await mcp.close();
      await server.close();
    }
  });

  it('exclusion list is exact and each entry has a reason', () => {
    expect(EXCLUSIONS.map((e) => e.name)).toEqual([...EXPECTED_EXCLUSIONS]);
    for (const entry of EXCLUSIONS) {
      if (!entry.cli || !entry.api) {
        expect(entry.why_not_cli_or_api?.trim(), `${entry.name}: why_not_cli_or_api`).toBeTruthy();
      }
      if (!entry.mcp) {
        expect(entry.why_not_mcp?.trim(), `${entry.name}: why_not_mcp`).toBeTruthy();
      }
    }
  });

  it('exclusion entries give a reason per surface', () => {
    expect(EXCLUSIONS.map((e) => e.name)).toEqual([...EXPECTED_EXCLUSIONS]);
    for (const entry of EXCLUSIONS) {
      expect(Object.hasOwn(entry, 'why_not_cli_or_api'), `${entry.name} has why_not_cli_or_api`).toBe(true);
      expect(Object.hasOwn(entry, 'why_not_mcp'), `${entry.name} has why_not_mcp`).toBe(true);

      const cliApiReason = entry.why_not_cli_or_api?.trim() ?? '';
      const mcpReason = entry.why_not_mcp?.trim() ?? '';

      if (!entry.cli || !entry.api) {
        expect(cliApiReason.length, `${entry.name}: non-empty why_not_cli_or_api`).toBeGreaterThan(0);
      }
      if (!entry.mcp) {
        expect(mcpReason.length, `${entry.name}: non-empty why_not_mcp`).toBeGreaterThan(0);
      }
      if ((!entry.cli || !entry.api) && !entry.mcp) {
        expect(cliApiReason, `${entry.name}: separate reasons per surface`).not.toBe(mcpReason);
      }
    }
  });

  // S7.43 (s7-recording-playback): saving a recording is a terminal command; the API and MCP have the exclusion.
  it('calls.recording.fetch is on the CLI, with the API and MCP exclusion', () => {
    const op = operations.get('calls.recording.fetch');
    expect(op?.surfaces).toEqual({ cli: true, api: false, mcp: false });
    expect(op?.scopes).toEqual(['read_sensitive']);
    const leaf = collectCliCommands(buildStubProgram()).find((l) => l.path === 'calls recording');
    expect(leaf && operationOf(leaf.command)).toBe('calls.recording.fetch');
    expect(EXCLUSIONS.find((e) => e.name === 'calls.recording.fetch')).toMatchObject({
      cli: true,
      api: false,
      mcp: false,
    });
  });

  // S20.82 (s20-flayr-link): a link stores a Flayr key at once (D112), so it is no operation; an MCP client that calls
  // it is refused by the written exclusion, and status and unlink are the operations around it.
  it('S20.82: an MCP client calling the Flayr link is refused by the written exclusion', async () => {
    expect(operations.get('character.flayr.link')).toBeUndefined();
    expect(EXCLUSIONS.find((e) => e.name === 'character.flayr.link')).toMatchObject({
      cli: true,
      api: false,
      mcp: false,
    });
    expect(COMMAND_EXCLUSIONS.some((e) => e.command === 'character flayr link')).toBe(true);
    const mcp = createMcpServer(
      operations,
      { home: join(tmpdir(), 'cardea-parity-stub') as HomePath, services: {} as never },
      { scope: 'full' },
    );
    expect(mcp.operations.map((op) => op.name)).not.toContain('character.flayr.link');
    const call = await mcp.callTool('character.flayr.link', {});
    expect(call.isError).toBe(true);
    expect(JSON.parse(call.content[0]?.text ?? '{}').error.code).toBe('unsupported_surface');
    expect(operations.get('character.flayr.status')?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    expect(operations.get('character.flayr.unlink')?.class).toBe('approval_required');
  });

  // S20 (s20-camera-mirror): the live camera is a route of the operator listener and no operation. It is
  // accepted because its exclusion is written down, on every surface, and for no other reason.
  it('the live camera, voice and room routes are no operations and have the written exclusion on every surface', async () => {
    for (const name of ['calls.live.camera', 'calls.live.voice', 'calls.live.room', 'characters.model']) {
      expect(operations.get(name)).toBeUndefined();
      expect(EXCLUSIONS.find((e) => e.name === name)).toMatchObject({ cli: false, api: false, mcp: false });
    }
    const server = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, {
        home: join(tmpdir(), 'cardea-parity-stub') as HomePath,
        services: {} as never,
      }),
      liveMedia: liveMediaMount({ media: { camera: () => undefined, room: () => undefined, voice: () => undefined } }),
      characterModels: characterModelMount({
        home: join(tmpdir(), 'cardea-parity-stub') as HomePath,
        answering: async () => undefined,
      }),
    });
    try {
      await server.ready();
      const media = operatorRoutes(server).filter(
        (route) => route.url.startsWith('/api/live/') || route.url === CHARACTER_MODEL_ROUTE,
      );
      // A new media route needs its own written exclusion and a line here.
      const excludedAs: Record<string, string> = {
        [LIVE_CAMERA_ROUTE]: 'calls.live.camera',
        [LIVE_ROOM_ROUTE]: 'calls.live.room',
        [LIVE_VOICE_ROUTE]: 'calls.live.voice',
        [CHARACTER_MODEL_ROUTE]: 'characters.model',
      };
      expect(media).toEqual([
        { method: 'GET', url: LIVE_CAMERA_ROUTE },
        { method: 'GET', url: LIVE_ROOM_ROUTE },
        { method: 'GET', url: LIVE_VOICE_ROUTE },
        { method: 'GET', url: CHARACTER_MODEL_ROUTE },
      ]);
      for (const route of media) {
        const name = excludedAs[route.url];
        expect(name && EXCLUSIONS.some((e) => e.name === name && !e.cli && !e.api && !e.mcp), route.url).toBe(true);
      }
    } finally {
      await server.close();
    }
  });

  // PANT-2787: registered is not enough. Each operation is invoked with the services of the process that
  // serves it; the CLI and the stdio MCP are one process, which holds no live calls of its own.
  it('every operation on the CLI and stdio MCP runs there, and none always says this process runs none', async () => {
    const home = scratchHome();
    const real = cliWiring({ CARDEA_HOME: home, CARDEA_TEST: '1' }).services;
    const services = stubbedServices(real);
    const on = (surface: 'cli' | 'mcp') =>
      operations.operations.filter((op) => op.surfaces[surface] && !isExcludedFrom(EXCLUSIONS, op.name, surface));
    expect(on('cli').length).toBeGreaterThan(50);
    expect(await neverRunsHere(on('cli'), services, home, 'cli')).toEqual([]);
    expect(await neverRunsHere(on('mcp'), services, home, 'mcp')).toEqual([]);

    // Without a way to ask the running service, the live-call and recording controls fail this check.
    const { inService: _ask, ...alone } = real;
    const without = (await neverRunsHere(on('cli'), stubbedServices(alone), home, 'cli')).map((f) => f.operation);
    expect(without).toEqual(
      expect.arrayContaining(['calls.live.end', 'calls.live.say', 'calls.recording.start', 'calls.recording.stop']),
    );

    // An operation registered on a surface that always throws there fails it too.
    const rogue: Operation<z.ZodTypeAny, z.ZodTypeAny> = {
      name: 'rogue.always-throws',
      description: 'Always throws.',
      input: z.object({ slug: z.string() }),
      output: z.object({}),
      surfaces: { cli: true, api: true, mcp: true },
      scopes: ['read'],
      mutates: false,
      async handler() {
        throw new ServiceOnlyError('Only another process can do this; this process runs none.');
      },
    };
    expect(await neverRunsHere([rogue], services, home, 'cli')).toEqual([
      { operation: 'rogue.always-throws', message: 'Only another process can do this; this process runs none.' },
    ]);
  }, 120_000);
});
