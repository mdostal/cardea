// C4.71: the four peer operations are on every surface in the classes of channels plan 4.9, with
// nothing excluded; the command that shows a token is the one that wraps no operation.
import { describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createAgentPeerServices } from '../../src/core/agent-peers.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup } from '../store/fixtures.js';
import { surfacesOver } from './a2a/support.js';

const OPS = ['a2a.peers.add', 'a2a.peers.list', 'a2a.peers.remove', 'a2a.peers.rotate'];

describe('C4.71 a2a operations', () => {
  it('a2a peer operations on every surface', async () => {
    const agentPeers = createAgentPeerServices();
    const h = await settingsHome({ services: () => ({ agentPeers }) });
    const s = await surfacesOver(h, { agentPeers });
    const readOnly = createMcpServer(operations, { home: h.home, services: s.services });
    onCleanup(() => readOnly.close());
    const named = (server: { operations: readonly { name: string }[] }) =>
      server.operations
        .map((op) => op.name)
        .filter((name) => name.startsWith('a2a.'))
        .sort();

    expect(named(operations)).toEqual(OPS);
    expect(named(s.mcp)).toEqual(OPS);
    expect(named(readOnly)).toEqual(['a2a.peers.list']);
    for (const name of OPS) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
      expect((await s.api(name, {})).statusCode, name).toBe(400);
    }
    const [add, list, remove, rotate] = OPS.map((name) => operations.get(name));
    for (const op of [add, rotate]) {
      expect(op).toMatchObject({ class: 'approval_required', mutates: true, scopes: ['admin'] });
      expect(op?.confirm).toMatchObject({ scriptable: false });
    }
    expect(remove).toMatchObject({ mutates: true, scopes: ['admin'], confirm: { scriptable: true } });
    expect(remove?.class).toBeUndefined();
    expect(list).toMatchObject({ mutates: false, scopes: ['read'] });
    expect(list?.confirm).toBeUndefined();

    expect(EXCLUSIONS.filter((entry) => entry.name.startsWith('a2a.'))).toEqual([]);
    const [command, ...others] = COMMAND_EXCLUSIONS.filter((entry) => entry.command.startsWith('a2a'));
    expect(others).toEqual([]);
    expect(command?.command).toBe('a2a peers token');
    expect(command?.reason.length).toBeGreaterThan(20);
  });
});
