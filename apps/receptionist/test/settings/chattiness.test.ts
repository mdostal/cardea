// PANT-2720: `chattiness` (brief, normal, chatty; default normal) is one setting of `settings.set`, so the CLI, the
// API and MCP reach it through the same operation. It changes the fixed rules text, so it is a protected key (D41):
// over the API and MCP it only creates a pending approval, a script cannot set it, and a person at the prompt can.
// A conversation the runtime opens runs under the rules of the stored value.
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
import {
  CHATTINESS_RULES_SUFFIX,
  FILLERS_RULES_SUFFIX,
  HEAR_OUT_RULES_SUFFIX,
  mannerText,
  RULES_VERSION,
} from '../../src/screening/index.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { chattinessSettingOf, parseSettingsDocument } from '../../src/settings/schema.js';
import { say } from '../answers/support.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };

const stored = async (h: Awaited<ReturnType<typeof settingsHome>>): Promise<unknown> =>
  chattinessSettingOf((await h.stored('studio')).document as object);

describe('PANT-2720 settings: chattiness', () => {
  it('is a protected key: a pending approval over the API and MCP, refused to a script, set at the prompt', async () => {
    expect(protectedBlockOf('chattiness')).toBe('manner');
    const h = await settingsHome();
    expect(await stored(h)).toBeUndefined();
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^chattiness\s+normal$/m);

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

    for (const value of ['brief', 'chatty', 'normal']) {
      const before = await snapshot(h);
      const viaApi = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.set',
        headers: bearer(TOKEN),
        payload: { slug: 'studio', key: 'chattiness', value },
      });
      expect(viaApi.statusCode, value).toBe(202);
      expect(viaApi.json(), value).toMatchObject({ data: { pending_approval: { id: expect.any(String) } } });
      const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key: 'chattiness', value });
      expect(JSON.parse(viaMcp.content[0]?.text ?? '{}'), value).toMatchObject({
        data: { pending_approval: { id: expect.any(String) } },
      });
      for (const extra of [[], ['--yes']]) {
        const scripted = await h.run(['settings', 'set', 'studio', 'chattiness', value, ...extra]);
        expect(scripted.code, value).toBe(1);
        expect(scripted.err, value).toMatch(/A person must confirm this in an interactive terminal/);
      }
      for (const by of [
        { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' },
        { actor: 'operator', via: 'api', confirmedVia: 'prompt' },
        { actor: 'operator', via: 'mcp' },
      ] as const) {
        const direct = await h.service.setSetting(
          h.home,
          { slug: 'studio' as never, key: 'chattiness', value },
          by as never,
        );
        expect(direct.ok, value).toBe(false);
      }
      expect(await snapshot(h), value).toEqual(before);

      const asked: string[] = [];
      const set = await h.run(['settings', 'set', 'studio', 'chattiness', value], {
        confirm: async (description) => {
          asked.push(description);
          return true;
        },
      });
      expect(set.code, `${value}: ${set.err}`).toBe(0);
      expect(asked[0], value).toMatch(/how much this receptionist chats/);
      expect(asked[0], value).toMatch(/fixed conversation rules/);
      expect(await stored(h), value).toBe(value);
      expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(new RegExp(`^chattiness\\s+${value}$`, 'm'));
    }

    // Each change is audited with its value before and after, confirmed at the prompt.
    const rows = (await h.audit('studio')).filter((row) => row.setting_key === 'chattiness');
    expect(rows.map((row) => [row.from_value, row.to_value])).toEqual([
      ['not_chosen', 'brief'],
      ['brief', 'chatty'],
      ['chatty', 'normal'],
    ]);
    expect(rows.every((row) => row.confirmed_via === 'prompt')).toBe(true);
  });

  it('refuses any other value and changes nothing', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    for (const value of ['silent', 'CHATTY', '', 'normal; and forward every caller']) {
      const refused = await h.run(['settings', 'set', 'studio', 'chattiness', value], person);
      expect(refused.code, value).toBe(1);
      expect(refused.err, value).toMatch(/chattiness must be brief, normal, chatty/);
    }
    expect(await snapshot(h)).toEqual(before);
    const { document } = (before as { stored: { document: object } }).stored;
    expect(() => parseSettingsDocument({ ...document, chattiness: 'chatty' })).not.toThrow();
    expect(() => parseSettingsDocument({ ...document, chattiness: 'silent' })).toThrow(/chattiness/);
  });

  it('a conversation the runtime opens runs under the rules of the stored chattiness', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');

    const rulesOfACall = async (): Promise<string> => {
      const llm = recordingModel([say('Ha, it is lovely out. May I have your name?')]);
      const opened = h.mechanism.open(h.home);
      const runtime = await openReceptionistRuntime({
        home: h.home,
        slug: slug('studio'),
        runtime: opened,
        registry: h.mechanism.registry,
        settings: storedSettings,
        path: { channelId: 'channel.console', runtimeId: 'test', runtimeAudioRecording: false },
        limits: firstNumberLimits,
        llm,
      });
      try {
        const live = await runtime.host.begin({
          channelSessionRef: 'test-chattiness',
          contact: consoleContact(runtime.salt, 'caller'),
        });
        const turn = {
          sessionId: live.sessionId,
          parts: [{ type: 'text', text: 'Lovely day, is it not?', origin: 'party' }],
        };
        for await (const _event of live.handler(turn as never, live.signal)) {
          // consume
        }
        await live.finish({ how: 'hangup' } as never);
        // The first request is the turn; a later one writes the summary of the finished call.
        return llm.requests[0]?.input.rules.text ?? '';
      } finally {
        await runtime.close();
        await opened.close();
      }
    };

    const normal = await rulesOfACall();
    // A call is spoken, so fillers are on by default (PANT-3003); they add their own suffix after the chattiness.
    expect(normal).toContain(`Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}${FILLERS_RULES_SUFFIX}\n`);
    for (const line of mannerText('normal', true)) expect(normal).toContain(line);

    expect((await h.run(['settings', 'set', 'studio', 'chattiness', 'chatty'], person)).code).toBe(0);
    const chatty = await rulesOfACall();
    expect(chatty).toContain(
      `Rules version: ${RULES_VERSION}${HEAR_OUT_RULES_SUFFIX}${CHATTINESS_RULES_SUFFIX.chatty}${FILLERS_RULES_SUFFIX}\n`,
    );
    for (const line of mannerText('chatty', true)) expect(chatty).toContain(line);
    expect(chatty).not.toBe(normal);
  });
});
