// C4.101: after the whole acceptance run everything that was written, logged or can be read is read, for
// every credential that was typed or made in it: the platforms' tokens, the agent's token and the pairing
// code. The platform's own numbers of the people who wrote are looked for too.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { slug as toSlug } from '../store/fixtures.js';
import { CARRIER_TOKEN, MODEL_KEY } from '../support/fake-providers.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { type ChannelsInstall, channelsInstall, PLATFORM_SECRETS, SLUG, TELEGRAM, TYPED } from './channels-rig.js';
import { acceptanceRun } from './channels-run.js';

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

const filesUnder = (root: string, rel = ''): string[] =>
  readdirSync(join(root, rel)).flatMap((name) => {
    const path = join(rel, name);
    return statSync(join(root, path)).isDirectory() ? filesUnder(root, path) : [path];
  });

describe('what the channels leave behind (C4.101)', () => {
  it('nothing secret leaks', async () => {
    c = await channelsInstall();
    const { h, api } = c;
    const { peer, code, robin, alex, model } = await acceptanceRun(c);
    // A number on its own, so that no longer number holds the code by chance.
    const bare = new RegExp(`(?<![0-9A-Za-z])${code}(?![0-9A-Za-z])`);
    const secrets = [...PLATFORM_SECRETS, peer.token, MODEL_KEY, CARRIER_TOKEN];
    const held = (text: string): string[] => [
      ...secrets.filter((one) => text.includes(one)).map((one) => one.slice(0, 20)),
      ...(bare.test(text) ? ['the pairing code'] : []),
    ];
    expect(held(`${peer.token} ${code}`)).toHaveLength(2);

    // Every operation that reads, over the API and over MCP.
    const mcp = createMcpServer(operations, { home: h.home, services: h.services }, { scope: 'full' });
    const calls = await c.calls();
    const sessions = [...new Set(c.events.map((event) => event.sessionId))];
    const asks: [string, Record<string, unknown>][] = [
      ...['channels.list', 'a2a.peers.list', 'contacts.identities.list', 'calls.list', 'calls.live.list'].map(
        (name): [string, Record<string, unknown>] => [name, { slug: SLUG }],
      ),
      ...['messages.list', 'settings.show', 'settings.rules.show'].map((name): [string, Record<string, unknown>] => [
        name,
        { slug: SLUG },
      ]),
      ...['status.get', 'doctor.run', 'settings.install.show', 'receptionist.list', 'approvals.list'].map(
        (name): [string, Record<string, unknown>] => [name, {}],
      ),
      ...calls.map(({ id }): [string, Record<string, unknown>] => ['calls.show', { slug: SLUG, id }]),
      ...sessions.map((id): [string, Record<string, unknown>] => ['calls.events', { slug: SLUG, session_id: id }]),
    ];
    expect(calls.length).toBeGreaterThan(4);
    for (const [name, input] of asks) {
      const answer = await api(name, input);
      expect(answer.status, `${name}: ${JSON.stringify(answer.body)}`).toBe(200);
      expect(held(JSON.stringify(answer.body)), name).toEqual([]);
      const tool = await mcp.callTool(name, input);
      expect(held(JSON.stringify(tool)), `${name} over MCP`).toEqual([]);
    }
    await mcp.close();

    expect(held(JSON.stringify(c.events))).toEqual([]);
    expect(held(JSON.stringify(model.turns))).toEqual([]);
    expect(h.logged()).toContain('request completed');
    expect(held(h.logged())).toEqual([]);

    // What is kept of the two that were made here is a hash, and not a plain one of a guessable code.
    const file = await openReceptionistFile(h.home, toSlug(SLUG));
    const [peers, codes] = await Promise.all([
      file.store.all<{ token_hash: string }>('select * from a2a_peers'),
      file.store.all<{ code_hash: string }>('select * from pairing_codes'),
    ]);
    await file.close();
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    expect(peers.map((row) => row.token_hash)).toEqual([sha(peer.token)]);
    expect(codes).toHaveLength(1);
    expect(codes[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(codes[0]?.code_hash).not.toBe(sha(code));

    // Every file of the home, read as bytes once the service has stopped.
    await h.started[0]?.close();
    const files = filesUnder(h.home);
    expect(files.filter((name) => name.endsWith('.db')).length).toBeGreaterThan(1);
    for (const name of files) {
      const text = readFileSync(join(h.home, name), 'latin1');
      if (name === SECRETS_FILE) {
        // Telegram's are still there; Discord's went when it was disconnected.
        expect(text).toContain(TYPED[TELEGRAM].BOT_TOKEN as string);
        expect(text).not.toContain('MARKERdiscord');
        expect(text).not.toContain(peer.token);
        expect(bare.test(text)).toBe(false);
        continue;
      }
      expect(held(text), name).toEqual([]);
      for (const account of [robin, alex])
        expect(text.includes(account.id), `${account.platform} in ${name}`).toBe(false);
    }
  });
});
