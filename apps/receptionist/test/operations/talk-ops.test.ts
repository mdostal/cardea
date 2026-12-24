// UI.71 (ui-talk-page): talk.start, talk.say and talk.end need `write`, talk.voice needs `read`; all
// four are registered operations, so the CLI, the operator API and MCP reach them alike. talk.voice
// says only whether local voice runs, and what it still needs, and never returns a link, an address or a token.
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLocalTalk } from '../../src/channels/local/service.js';
import { createScriptedHost, loadConvoScript } from '../../src/channels/scripted.js';
import { registerCommands as registerTalk } from '../../src/cli/commands/talk.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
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

    // talk.voice: a yes or no, who answers (PANT-3420) and what is missing (PANT-3415), never a link, an
    // address or a token.
    expect(outputNames('talk.voice')).toEqual(['configured', 'via', 'missing']);
    expect((await api.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: true, via: 'local' });
    const offServices = await talkServices(false);
    const off = apiClient({ home, services: offServices }, { scopes: ['read'] });
    expect((await off.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: false });
    Object.assign(offServices.talk ?? {}, { voiceMissing: async () => 'speech_key' });
    expect((await off.post('talk.voice', { slug: 'studio' })).data).toEqual({
      configured: false,
      missing: 'speech_key',
    });
    // With no local pair, the receptionist's Google key lets Gemini Live answer; the local pair wins while it runs.
    Object.assign(offServices.talk ?? {}, { voiceLive: async () => true });
    expect((await off.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: true, via: 'gemini_live' });
    Object.assign(deps.services.talk ?? {}, { voiceLive: async () => true });
    expect((await api.post('talk.voice', { slug: 'studio' })).data).toEqual({ configured: true, via: 'local' });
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

  it('no operation takes a vouched identity: the API and MCP refuse the field (PANT-3005)', async () => {
    // `--vouched` is a terminal flag of `cardea talk`, written down as a surface exclusion; no operation input
    // has a field that could raise a caller from a claim. (`min_assurance` is the operator's floor for account
    // answers, a setting about what is needed, never a claim about who calls.)
    const VOUCHING = /^(?!min_assurance$).*(vouch|assurance|verified|attested)/i;
    for (const op of operations.operations) {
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
      walk(z.toJSONSchema(op.input, { io: 'input', unrepresentable: 'any' }));
      expect(
        names.filter((name) => VOUCHING.test(name)),
        op.name,
      ).toEqual([]);
    }
    expect(EXCLUSIONS).toContainEqual(
      expect.objectContaining({ name: 'talk --vouched', cli: true, api: false, mcp: false }),
    );

    const deps = { home, services: await talkServices(false) };
    for (const client of [apiClient(deps, { scopes: ['write'] }), mcpClient(deps, { scopes: ['write'] })]) {
      const call = 'post' in client ? client.post : client.callTool;
      for (const extra of [{ vouched: true }, { vouched_by: 'terminal' }, { assurance: 'carrier_attested' }]) {
        const refused = await call('talk.start', { slug: 'studio', caller_label: 'Riley test', ...extra });
        expect(refused.status, JSON.stringify(extra)).toBe(400);
      }
      // The flag is no operation of its own on either surface.
      expect((await call('talk --vouched', { slug: 'studio' })).status).toBeGreaterThanOrEqual(400);
    }
  });

  it('refuses bad input before it reaches a session', async () => {
    const api = apiClient({ home, services: await talkServices(false) }, { scopes: ['write'] });
    expect((await api.post('talk.say', { session_id: '../x', text: 'hi' })).status).toBe(400);
    expect((await api.post('talk.say', { session_id: 'scripted-0001', text: '   ' })).status).toBe(400);
    const unknown = await api.post('talk.say', { session_id: 'scripted-9999', text: 'hi' });
    expect(unknown.error).toContain('talk.start');
  });
});
