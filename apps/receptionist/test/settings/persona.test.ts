// PANT-3003: how a receptionist answers "what can you do" is the `persona.*` settings: offers tied to what they need,
// fillers (on for a spoken conversation, never a typed one), example tasks tied to knowledge levels, and the
// department and purpose. Callers hear this text, so every key is protected (D41): over the API and MCP it only
// creates a pending approval, a script cannot set it, and a person at the prompt can. A conversation the runtime
// opens lists only the example tasks of the levels it reads (D58). Invented wording only.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { FILLERS_RULES_SUFFIX, HEAR_OUT_RULES_SUFFIX, RULES_VERSION } from '../../src/screening/index.js';
import { personaOf } from '../../src/settings/persona.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { parseSettingsDocument } from '../../src/settings/schema.js';
import { say } from '../answers/support.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };
const KEYS = [
  'persona.offers.add',
  'persona.offers.remove',
  'persona.fillers',
  'persona.examples.add',
  'persona.examples.remove',
  'persona.department',
  'persona.purpose',
  'persona.playbook',
];

const PLAYBOOK = `Let them pitch first. ${'Then ask. '.repeat(190)}`.trim();

const persona = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  personaOf((await h.stored('studio')).document as object);

describe('PANT-3003 settings: persona', () => {
  it('every key is protected: a pending approval over the API and MCP, refused to a script, set at the prompt', async () => {
    for (const key of KEYS) expect(protectedBlockOf(key), key).toBe('persona');
    const h = await settingsHome();
    const shown = (await h.run(['settings', 'show', 'studio'])).out;
    expect(shown).toMatch(/^persona\.offers\s+default \(built from what is on\)$/m);
    expect(shown).toMatch(/^persona\.fillers\s+true$/m);

    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );
    onCleanup(async () => {
      await mcp.close();
      await app.close();
    });

    const offer = 'transfer: pass on a call to the right person';
    const before = await snapshot(h);
    const viaApi = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'persona.offers.add', value: offer },
    });
    expect(viaApi.statusCode).toBe(202);
    const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key: 'persona.fillers', value: 'false' });
    expect(JSON.parse(viaMcp.content[0]?.text ?? '{}')).toMatchObject({
      data: { pending_approval: { id: expect.any(String) } },
    });
    for (const extra of [[], ['--yes']]) {
      const scripted = await h.run(['settings', 'set', 'studio', 'persona.purpose', 'Anything', ...extra]);
      expect(scripted.code).toBe(1);
      expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    }
    expect(await snapshot(h)).toEqual(before);

    const asked: string[] = [];
    const confirm = {
      confirm: async (description: string) => {
        asked.push(description);
        return true;
      },
    };
    for (const [key, value] of [
      ['persona.offers.add', offer],
      ['persona.offers.add', 'partner_fit: see whether we are a fit to work together'],
      ['persona.fillers', 'false'],
      ['persona.examples.add', 'receptionist: check where an order stands'],
      ['persona.examples.add', 'private: read out the month-end figures'],
      ['persona.department', 'the front desk team'],
      ['persona.purpose', 'I help our customers find the right person.'],
      ['persona.playbook', PLAYBOOK],
    ]) {
      const set = await h.run(['settings', 'set', 'studio', key as string, value as string], confirm);
      expect(set.code, `${key}: ${set.err}`).toBe(0);
    }
    expect(asked[0]).toMatch(/what it offers/);
    expect(await persona(h)).toEqual({
      offers: [
        { kind: 'transfer', text: 'pass on a call to the right person' },
        { kind: 'partner_fit', text: 'see whether we are a fit to work together' },
      ],
      fillers: false,
      examples: [
        { level: 'receptionist', text: 'check where an order stands' },
        { level: 'private', text: 'read out the month-end figures' },
      ],
      department: 'the front desk team',
      purpose: 'I help our customers find the right person.',
      referral: {},
      playbook: PLAYBOOK,
    });
    const after = (await h.run(['settings', 'show', 'studio'])).out;
    expect(after).toMatch(/^persona\.offers\s+transfer: pass on a call to the right person; partner_fit: /m);

    // Removed by how settings show lists it, or by its words; cleared with none.
    for (const [key, value] of [
      ['persona.offers.remove', offer],
      ['persona.examples.remove', 'read out the month-end figures'],
      ['persona.department', 'none'],
    ]) {
      expect((await h.run(['settings', 'set', 'studio', key as string, value as string], person)).code, key).toBe(0);
    }
    const left = await persona(h);
    expect(left.offers.map((o) => o.kind)).toEqual(['partner_fit']);
    expect(left.examples.map((e) => e.level)).toEqual(['receptionist']);
    expect(left.department).toBeUndefined();

    // The audit records the flag's value, and only that persona text changed, never the text itself.
    const rows = (await h.audit('studio')).filter((row) => String(row.setting_key).startsWith('persona.'));
    expect(rows.find((row) => row.setting_key === 'persona.fillers')).toMatchObject({
      from_value: 'true',
      to_value: 'false',
    });
    expect(JSON.stringify(rows)).not.toContain('pass on a call');
    expect(rows.every((row) => row.confirmed_via === 'prompt')).toBe(true);
  });

  it('refuses an offer of an unknown kind, an example of no level, and text over its cap', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    for (const [key, value] of [
      ['persona.offers.add', 'teleport: beam you up'],
      ['persona.offers.add', 'no kind given'],
      ['persona.offers.add', `message: ${'x'.repeat(121)}`],
      ['persona.offers.remove', 'message: never added'],
      ['persona.examples.add', 'Not A Level: a task'],
      ['persona.fillers', 'sometimes'],
      ['persona.purpose', 'x'.repeat(301)],
      ['persona.playbook', 'x'.repeat(2001)],
    ]) {
      const refused = await h.run(['settings', 'set', 'studio', key as string, value as string], person);
      expect(refused.code, `${key}=${value}`).toBe(1);
    }
    expect(await snapshot(h)).toEqual(before);
    const { document } = (before as { stored: { document: object } }).stored;
    expect(() =>
      parseSettingsDocument({ ...document, persona: { offers: [{ kind: 'message', text: 'take a message' }] } }),
    ).not.toThrow();
    expect(() =>
      parseSettingsDocument({ ...document, persona: { offers: [{ kind: 'teleport', text: 'x' }] } }),
    ).toThrow(/persona/);
  });

  it('a conversation lists only the example tasks of the levels it reads, and fillers only when spoken', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    for (const [key, value] of [
      ['recording.audio_default', 'false'],
      ['knowledge.levels', 'receptionist'],
      ['persona.examples.add', 'receptionist: check where an order stands'],
      ['persona.examples.add', 'role: change the delivery address on an account'],
      ['persona.examples.add', 'private: read out the month-end figures'],
    ]) {
      expect((await h.run(['settings', 'set', 'studio', key as string, value as string], person)).err, key).toBe('');
    }

    const rulesOf = async (channelKind?: 'message' | 'live'): Promise<string> => {
      const llm = recordingModel([say('I can check where an order stands. May I have your name?')]);
      const opened = h.mechanism.open(h.home);
      const runtime = await openReceptionistRuntime({
        home: h.home,
        slug: slug('studio'),
        runtime: opened,
        registry: h.mechanism.registry,
        settings: storedSettings,
        path: {
          channelId: 'channel.console',
          runtimeId: 'test',
          runtimeAudioRecording: false,
          ...(channelKind === undefined ? {} : { channelKind }),
        },
        limits: firstNumberLimits,
        llm,
      });
      try {
        const live = await runtime.host.begin({
          channelSessionRef: 'test-persona',
          contact: consoleContact(runtime.salt, 'caller'),
        });
        const turn = {
          sessionId: live.sessionId,
          parts: [{ type: 'text', text: 'What can you do for me?', origin: 'party' }],
        };
        for await (const _event of live.handler(turn as never, live.signal)) {
          // consume
        }
        await live.finish({ how: 'hangup' } as never);
        return llm.requests[0]?.input.rules.text ?? '';
      } finally {
        await runtime.close();
        await opened.close();
      }
    };

    const spoken = await rulesOf();
    expect(spoken).toContain('Example tasks:\n- check where an order stands');
    // `role` is not granted, and `private` is never told to a guest (D58).
    expect(spoken).not.toContain('delivery address');
    expect(spoken).not.toContain('month-end');
    expect(spoken).toContain(`Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}${FILLERS_RULES_SUFFIX}\n`);

    const typed = await rulesOf('message');
    expect(typed).toContain(`Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}\n`);
    expect(typed).not.toContain('"hmm"');

    expect((await h.run(['settings', 'set', 'studio', 'persona.fillers', 'false'], person)).code).toBe(0);
    expect(await rulesOf()).toContain(`Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}\n`);
  });
});
