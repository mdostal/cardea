// C4.27: the four channels operations are on every surface, each in its class of channels plan 4.9,
// with nothing excluded. `channels.list` reads; `channels.connect` waits for a person; `channels.audience`
// waits for a person to widen to guests and takes a confirmation to narrow; `channels.disconnect` takes
// a confirmation. A typed confirmation never stands in for a person (`scriptable` is false wherever an
// approval is needed). `test/control/parity.test.ts` keeps its exclusion list unchanged.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operationOf } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { captureLogger, TOKEN } from '../http/support.js';

const OPS = ['channels.list', 'channels.connect', 'channels.audience', 'channels.disconnect'] as const;

function cliLeaves(command: Command, path: string[] = []): { path: string; op: string | undefined }[] {
  if (command.commands.length === 0)
    return path.length === 0 ? [] : [{ path: path.join(' '), op: operationOf(command) }];
  return command.commands.flatMap((sub) => cliLeaves(sub, [...path, sub.name()]));
}

const scriptable = (name: string, input: Record<string, unknown>) => {
  const value = operations.get(name)?.confirm?.scriptable;
  return typeof value === 'function' ? value(input as never) : value;
};

describe('C4.27 channels operations on every surface', () => {
  it('channels operations on every surface', async () => {
    // CLI: one command per operation, `cardea channels <verb>`.
    const program = createProgram({
      registry: operations,
      services: {} as never,
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const channelCommands = cliLeaves(program).filter((leaf) => leaf.path.startsWith('channels '));
    expect(channelCommands).toEqual([
      { path: 'channels list', op: 'channels.list' },
      { path: 'channels connect', op: 'channels.connect' },
      { path: 'channels audience', op: 'channels.audience' },
      { path: 'channels disconnect', op: 'channels.disconnect' },
    ]);

    // API: one route per operation.
    const home = join(tmpdir(), 'cardea-channels-surfaces-stub') as HomePath;
    const routes = new Set<string>();
    const server = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home, services: {} as never }),
    });
    server.addHook('onRoute', (route) => {
      if (route.url.startsWith('/api/v1/operations/channels.'))
        routes.add(route.url.slice('/api/v1/operations/'.length));
    });
    await server.ready();
    // MCP: all four at scope full; read-only MCP (the default) has the list only.
    const full = createMcpServer(operations, { home, services: {} as never }, { scope: 'full' });
    const readOnly = createMcpServer(operations, { home, services: {} as never });
    try {
      expect([...routes].sort()).toEqual([...OPS].sort());
      expect(full.operations.map((op) => op.name).filter((name) => name.startsWith('channels.'))).toEqual([...OPS]);
      expect(readOnly.operations.map((op) => op.name).filter((name) => name.startsWith('channels.'))).toEqual([
        'channels.list',
      ]);
    } finally {
      await full.close();
      await readOnly.close();
      await server.close();
    }

    // The classes of plan 4.9.
    const [list, connect, audience, disconnect] = OPS.map((name) => operations.get(name));
    for (const op of [list, connect, audience, disconnect]) {
      expect(op?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    }
    // list: read.
    expect(list).toMatchObject({ mutates: false, scopes: ['read'] });
    expect(list?.class).toBeUndefined();
    expect(list?.confirm).toBeUndefined();
    // connect: approval-required; no script can give its confirmation.
    expect(connect).toMatchObject({ class: 'approval_required', mutates: true, scopes: ['admin'] });
    expect(scriptable('channels.connect', { slug: 'studio', adapter: 'channel.test-chat' })).toBe(false);
    // audience: approval-required to widen, confirmed to narrow.
    expect(audience).toMatchObject({ mutates: true, scopes: ['admin'], approvalRequiredWhenLabel: 'audience=guests' });
    expect(audience?.class).toBeUndefined();
    const widen = { slug: 'studio', adapter: 'channel.test-chat', audience: 'guests' };
    const narrow = { ...widen, audience: 'operator_only' };
    expect(audience?.approvalRequiredWhen?.(widen as never)).toBe(true);
    expect(audience?.approvalRequiredWhen?.(narrow as never)).toBe(false);
    expect(scriptable('channels.audience', widen)).toBe(false);
    expect(scriptable('channels.audience', narrow)).toBe(true);
    // disconnect: confirmed, and a script may give the confirmation.
    expect(disconnect).toMatchObject({ mutates: true, scopes: ['admin'] });
    expect(disconnect?.class).toBeUndefined();
    expect(disconnect?.approvalRequiredWhen).toBeUndefined();
    expect(disconnect?.confirm?.required({ slug: 'studio', adapter: 'channel.test-chat' })).toBe(true);
    expect(scriptable('channels.disconnect', { slug: 'studio', adapter: 'channel.test-chat' })).toBe(true);

    // Nothing excluded on any surface.
    expect(EXCLUSIONS.filter((entry) => entry.name.startsWith('channels'))).toEqual([]);
    expect(COMMAND_EXCLUSIONS.filter((entry) => entry.command.startsWith('channels'))).toEqual([]);
  });
});
