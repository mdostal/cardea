// M5.62: `incoming-calls` never receives knowledge, even if stored settings were edited by hand
// to include an `answers` block and `may_respond: true`.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { HOURS, HOURS_QUESTION, say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };

describe('M5.62 incoming-calls type', () => {
  it('incoming-calls never receives knowledge', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');

    // settings.rules.set answers is refused for incoming-calls with a sentence naming the type change needed.
    const refused = await h.run(['settings', 'rules', 'set', 'studio', 'answers', '--sources', 'faq'], person);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(/incoming-calls/);
    expect(refused.err).toMatch(/type full/);

    // Edit stored settings by hand to force level=responding, may_respond=true, and an answers block.
    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    const store = await stores.get(slug('studio'));
    await createSqliteGraphStorage(store).putNode({
      ...HOURS,
      props: {},
      provenance: 'operator',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    const rawSettings = JSON.parse(
      (await store.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', ['settings']))?.value ?? '{}',
    );
    rawSettings.type = 'incoming-calls';
    rawSettings.level = 'responding';
    rawSettings.response_rules = {
      version: 1,
      may_respond: true,
      screening: { version: 1, ...screening },
      answers: {
        version: 1,
        sources: ['faq', 'offer', 'info'],
        max_entries_per_turn: 3,
        when_unknown: 'take_message',
        never_say: [],
      },
    };
    await store.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [
      'settings',
      JSON.stringify(rawSettings),
    ]);
    await stores.closeAll();
    await system.close();

    const llm = recordingModel([say('I can take a message for you.')]);
    const opened = h.mechanism.open(h.home);
    onCleanup(() => opened.close());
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
    onCleanup(() => runtime.close());

    const live = await runtime.host.begin({
      channelSessionRef: 'test-incoming',
      contact: consoleContact(runtime.salt, 'caller'),
    });
    const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: HOURS_QUESTION, origin: 'party' }] };
    for await (const _event of live.handler(turn as never, live.signal)) {
      // consume
    }
    const given = llm.requests.at(-1)?.input.context ?? [];
    await live.finish({ how: 'hangup' } as never);

    const memoryParts = given.filter((p) => p.origin === 'memory');
    expect(memoryParts).toEqual([]);
  });
});
