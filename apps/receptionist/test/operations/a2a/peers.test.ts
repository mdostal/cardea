// C4.63: an agent is let in by a person. Over the API and MCP adding one or taking its token away only
// asks; the token is made by a command at a terminal, shown once, and no operation ever returns it.
import { describe, expect, it } from 'vitest';
import { createAgentPeerServices, createAgentPeers } from '../../../src/core/agent-peers.js';
import { readReceptionistFile } from '../../../src/store/receptionist-store.js';
import { settingsHome } from '../../settings/helpers.js';
import { slug } from '../../store/fixtures.js';
import { surfacesOver } from './support.js';

const LABEL = 'Agent of Example Partners';
const TOKEN = /[A-Za-z0-9_-]{43}/;

describe('C4.63 peers and their tokens', () => {
  it('peer tokens are shown once and stored hashed', async () => {
    const h = await settingsHome({ services: () => ({ agentPeers: createAgentPeerServices() }) });
    const s = await surfacesOver(h, { agentPeers: createAgentPeerServices() });
    const peers = createAgentPeers(h.home, slug('studio'));
    const works = (token: string) => peers.identify(token);
    const token = (id: string, at = s.person) => h.run(['a2a', 'peers', 'token', 'studio', id], at);
    const listed = async () =>
      ((await s.api('a2a.peers.list', { slug: 'studio' })).json() as { data: { peers: { id: string }[] } }).data.peers;

    // Over the API and MCP: a pending approval, and no peer.
    const asked = await s.api('a2a.peers.add', { slug: 'studio', label: LABEL });
    expect(asked.statusCode).toBe(202);
    const { id: approval } = (asked.json() as { data: { pending_approval: { id: string } } }).data.pending_approval;
    expect((await s.mcp.callTool('a2a.peers.add', { slug: 'studio', label: LABEL })).content[0]?.text).toContain(
      'pending_approval',
    );
    expect(await listed()).toEqual([]);
    expect((await h.run(['a2a', 'peers', 'add', 'studio', LABEL, '--yes'])).code).toBe(1);
    expect(await listed()).toEqual([]);

    // Approved at the terminal: an id, and no token anywhere in what is printed.
    const approved = await h.run(['approve', approval], s.person);
    expect(approved.err).toBe('');
    const [added] = await listed();
    const id = added?.id as string;
    expect(added).toMatchObject({ id: expect.stringMatching(/^peer_[0-9a-f]{16}$/), state: 'waiting' });
    expect(approved.out).not.toMatch(TOKEN);

    // The token needs a terminal, is printed once, and only its hash is kept.
    const noTerminal = await h.run(['a2a', 'peers', 'token', 'studio', id]);
    expect(noTerminal).toMatchObject({ code: 1, out: '' });
    expect(noTerminal.err).toContain('not a terminal');
    expect(await listed()).toMatchObject([{ state: 'waiting' }]);
    const made = await token(id);
    expect(made.err).toBe('');
    const [first] = made.out.match(TOKEN) ?? [];
    if (first === undefined) throw new Error('no token was printed');
    expect(made.out.split(first)).toHaveLength(2);
    expect(await works(first)).toBe(id);
    const again = await token(id);
    expect(again).toMatchObject({ code: 1, out: '' });
    expect(again.err).not.toContain(first);
    const rows = await readReceptionistFile(h.home, slug('studio'), async (db) => ({
      peers: await db.all<Record<string, unknown>>('select * from a2a_peers'),
      audit: await db.all<Record<string, unknown>>("select * from audit_log where kind like 'a2a%' order by rowid"),
    }));
    expect(JSON.stringify(rows)).not.toContain(first);
    expect(JSON.stringify(rows.audit)).not.toContain(LABEL);
    expect(rows.audit.map((row) => row.reason)).toEqual(['added', 'token_made']);

    // The list: the label is marked as text somebody typed, on both surfaces, and there is no token.
    const list = await s.api('a2a.peers.list', { slug: 'studio' });
    const answer = list.json() as { data: unknown; untrusted: unknown };
    expect(JSON.stringify(answer.data)).not.toContain(LABEL);
    expect(JSON.stringify(answer.untrusted)).toContain(LABEL);
    const viaMcp = JSON.stringify(await s.mcp.callTool('a2a.peers.list', { slug: 'studio' }));
    for (const out of [list.body, viaMcp]) expect(out).not.toContain(first);

    // Rotate: asks over the API; done at the terminal the old token fails at once, with no new one in sight.
    expect((await s.api('a2a.peers.rotate', { slug: 'studio', peer: id })).statusCode).toBe(202);
    expect(await works(first)).toBe(id);
    const rotated = await h.run(['a2a', 'peers', 'rotate', 'studio', id], s.person);
    expect(rotated.err).toBe('');
    expect(rotated.out).not.toMatch(TOKEN);
    expect(await works(first)).toBeUndefined();
    const [second] = (await token(id)).out.match(TOKEN) ?? [];
    expect(second).not.toBe(first);
    expect(await works(second as string)).toBe(id);

    // Remove: confirmed, the token fails and no new one can be made.
    expect((await s.api('a2a.peers.remove', { slug: 'studio', peer: id })).statusCode).not.toBe(200);
    expect(await works(second as string)).toBe(id);
    expect((await h.run(['a2a', 'peers', 'remove', 'studio', id], s.person)).err).toBe('');
    expect(await works(second as string)).toBeUndefined();
    expect((await token(id)).code).toBe(1);
    expect((await h.run(['a2a', 'peers', 'rotate', 'studio', id], s.person)).code).toBe(1);
    expect(await listed()).toMatchObject([{ id, state: 'removed' }]);
  });
});
