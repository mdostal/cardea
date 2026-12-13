// UI.71 (ui-talk-page): talk.start, talk.say and talk.end need `write`, talk.voice needs `read`; all
// four are registered operations, so the CLI, the operator API and MCP reach them alike. talk.voice
// says only whether local voice is set up and never returns a link, an address or a token.
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { createLocalTalk } from '../../src/channels/local/service.js';
import { createScriptedHost, loadConvoScript } from '../../src/channels/scripted.js';
import { registerCommands as registerTalk } from '../../src/cli/commands/talk.js';
import type { HomePath } from '../../src/home/resolve.js';
import { operationOf } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { baseConfig } from '../screening/fixtures.js';
import { apiClient, mcpClient } from '../support/control-clients.js';
import { conversationFixture, fakeClock } from '../support/scripted-conversation.js';

const home = '/nonexistent/cardea-home' as HomePath;
const TALK_OPS = ['talk.start', 'talk.say', 'talk.end', 'talk.voice'];

async function talkServices(voiceConfigured: boolean): Promise<OperationServices> {
  const script = await loadConvoScript(conversationFixture('fit-forward.convo.yaml'));
  const config = baseConfig();
  const talk = createLocalTalk({
    timers: fakeClock().timers,
    receptionist: async () => ({
      host: createScriptedHost(script, { config, write: () => {} }).host,
      salt: 'talk-ops-test-salt',
      labelOf: (id) => config.forwardTargets.find((t) => t.id === id)?.label,
      voiceConfigured,
    }),
  });
  return { talk } as unknown as OperationServices;
}

/** Every property name in an operation's output JSON Schema. */
function outputNames(name: string): string[] {
  const op = operations.get(name);
  const names: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (typeof node === 'object' && node !== null) {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'properties' && typeof value === 'object' && value !== null) names.push(...Object.keys(value));
        walk(value);
      }
    }
  };
  walk(op?.output.toJSONSchema());
  return names;
}

describe('talk operations', () => {
  it('talk operations and scopes', async () => {
    // Scopes, and one registry behind every surface.
    expect(TALK_OPS.map((n) => operations.get(n)?.scopes)).toEqual([['write'], ['write'], ['write'], ['read']]);
    const tools = mcpClient({ home, services: {} as OperationServices }, { scopes: ['read'] }).listTools();
    for (const name of TALK_OPS) expect(tools.map((t) => t.name)).toContain(name);
    const program = new Command('cardea');
    registerTalk(program);
    const session = program.commands.find((c) => c.name() === 'talk-session');
    expect(Object.fromEntries((session?.commands ?? []).map((c) => [c.name(), operationOf(c)]))).toEqual({
      start: 'talk.start',
      say: 'talk.say',
      end: 'talk.end',
      voice: 'talk.voice',
    });

    // A read-only token cannot talk, on either surface, but may ask about voice.
    const deps = { home, services: await talkServices(true) };
    for (const client of [apiClient(deps, { scopes: ['read'] }), mcpClient(deps, { scopes: ['read'] })]) {
      const call = 'post' in client ? client.post : client.callTool;
      expect((await call('talk.start', { slug: 'studio' })).status).toBe(403);
      expect((await call('talk.say', { session_id: 'scripted-0001', text: 'hello' })).status).toBe(403);
      expect((await call('talk.end', { session_id: 'scripted-0001' })).status).toBe(403);
      expect((await call('talk.voice', { slug: 'studio' })).status).toBe(200);
    }

    // A whole conversation over the API: replies only under `untrusted`, a simulated forward named by label.
    const api = apiClient(deps, { scopes: ['read', 'write'] });
    const started = await api.post('talk.start', { slug: 'studio', caller_label: 'Riley test' });
    expect(started.status).toBe(200);
    const sessionId = (started.data as { session_id: string }).session_id;
    const lines = (await loadConvoScript(conversationFixture('fit-forward.convo.yaml'))).caller;
    let last = started;
    for (const text of lines) {
      last = await api.post('talk.say', { session_id: sessionId, text });
      expect(last.status).toBe(200);
      expect(last.untrusted?.map((u) => [u.path, u.source])).toEqual([['$.replies', 'assistant']]);
      expect(JSON.stringify(last.data)).not.toContain('Thank');
    }
    expect((last.data as { outcome: unknown }).outcome).toEqual({
      kind: 'forwarded',
      target_id: 'studio-desk',
      target_label: 'Studio desk',
      mode: 'simulated',
      reached: 'unknown',
    });
    const ended = await api.post('talk.end', { session_id: sessionId });
    expect(ended.data).toEqual({ session_id: sessionId, outcome: (last.data as { outcome: unknown }).outcome });

    // talk.voice: a yes or no, never a link, an address or a token.
    expect(outputNames('talk.voice')).toEqual(['configured']);
    expect((await api.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: true });
    const off = apiClient({ home, services: await talkServices(false) }, { scopes: ['read'] });
    expect((await off.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: false });
    for (const name of TALK_OPS) {
      for (const key of outputNames(name)) expect(key).not.toMatch(/url|link|token|address|host|port|secret/i);
    }

    // Without the operator service there are no sessions: the error names the fix.
    const bare = apiClient({ home, services: {} as OperationServices }, { scopes: ['read', 'write'] });
    const refused = await bare.post('talk.start', { slug: 'studio' });
    expect(refused.status).toBe(400);
    expect(refused.error).toContain('cardea start');
    expect((await bare.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: false });
  });

  it('refuses bad input before it reaches a session', async () => {
    const api = apiClient({ home, services: await talkServices(false) }, { scopes: ['write'] });
    expect((await api.post('talk.say', { session_id: '../x', text: 'hi' })).status).toBe(400);
    expect((await api.post('talk.say', { session_id: 'scripted-0001', text: '   ' })).status).toBe(400);
    const unknown = await api.post('talk.say', { session_id: 'scripted-9999', text: 'hi' });
    expect(unknown.error).toContain('talk.start');
  });
});
