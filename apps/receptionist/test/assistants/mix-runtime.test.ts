// PANT-3359 (D108): a mixed role on real calls. The pick is made before the first word and stays for the call;
// whichever assistant answers, the role decides what is known, so an assistant that also holds another role
// never brings that role's knowledge. The call record keeps the pick. PANT-3386: the assistants of a mix may
// differ in voice, and each call greets as the one it is recorded with. Invented text only.
import { firstNumberLimits, type KnowledgeNodeInput } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { HOURS, HOURS_QUESTION, say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };

/** What only the desk role knows, at a level a guest may hear. */
const DESK_FACT = 'The parking code for the loading dock is Heron.';
const DESK: KnowledgeNodeInput = {
  id: 'kn-dock',
  kind: 'faq',
  title: 'Parking code',
  body: DESK_FACT,
  visibility: 'public',
};

async function putNodes(h: SettingsHome, name: string, nodes: KnowledgeNodeInput[]): Promise<void> {
  const system = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, system);
  try {
    const graph = createSqliteGraphStorage(await stores.get(slug(name)));
    for (const node of nodes) {
      await graph.putNode({
        ...node,
        props: {},
        provenance: 'operator',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      });
    }
  } finally {
    await stores.closeAll();
    await system.close();
  }
}

async function ok(h: SettingsHome, argv: string[]): Promise<string> {
  const result = await h.run(argv, person);
  expect(result.err, argv.join(' ')).toBe('');
  return result.out;
}

describe('a mixed role on calls (PANT-3359)', () => {
  it('keeps its own knowledge whichever assistant answers, and records the pick', async () => {
    const h = await settingsHome();
    await h.add('desk');
    const { operatorSegments: _segments, ...screening } = baseInput();
    for (const name of ['studio', 'desk']) await h.storeRuleBlock(name, 'screening', { version: 1, ...screening });
    await putNodes(h, 'studio', [{ ...HOURS }]);
    await putNodes(h, 'desk', [DESK]);

    await ok(h, ['assistants', 'set', 'ada', '--name', 'Ada']);
    await ok(h, ['assistants', 'set', 'bo', '--name', 'Bo']);
    // Bo also answers the desk role; on a studio call it knows only what the studio knows.
    await ok(h, ['roles', 'assign', 'desk', '--audience', 'outside', '--default', 'bo']);
    await ok(h, [
      ...['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo'],
      ...['--pick', 'mix', '--weight', 'ada=1', '--weight', 'bo=1'],
    ]);
    const set = ['settings', 'set', 'studio'];
    await ok(h, [...set, 'recording.audio_default', 'false']);
    await ok(h, [...set, 'type', 'full']);
    await ok(h, ['settings', 'rules', 'set', 'studio', 'answers', '--never-say', 'money back']);
    await ok(h, [...set, 'level', 'responding']);
    await ok(h, [...set, 'response_rules.may_respond', 'true']);

    const llm = recordingModel([say('Weekdays from nine to five.')]);
    const opened = h.mechanism.open(h.home);
    onCleanup(() => opened.close());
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
        assistant: async () => undefined,
      },
      limits: firstNumberLimits,
      llm,
    });
    onCleanup(() => runtime.close());
    // Before a call there is nobody to pick for: no assistant is named.
    expect((await runtime.screening()).assistantName).toBeUndefined();

    const names = new Set<string>();
    let ownKnowledge = false;
    for (let i = 0; i < 12; i += 1) {
      const from = llm.requests.length;
      const live = await runtime.host.begin({
        channelSessionRef: `call-${i}`,
        contact: consoleContact(runtime.salt, `caller-${i}`),
      });
      for (const text of [HOURS_QUESTION, 'What is the parking code?']) {
        const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text, origin: 'party' }] };
        for await (const _event of live.handler(turn as never, live.signal));
      }
      const requests = llm.requests.slice(from);
      await live.finish({ how: 'hangup' } as never);
      expect(requests.length).toBeGreaterThan(0);
      const memory = requests
        .flatMap((req) => req.input.context)
        .flatMap((p) => (p.origin === 'memory' && p.type === 'text' ? [p.text] : []))
        .join('\n');
      expect(memory).not.toContain('Heron');
      if (memory.includes(HOURS.body)) ownKnowledge = true;
      expect(requests.map((req) => req.input.rules.text).join('\n')).not.toContain('Heron');
      // One assistant for the whole call.
      const named = new Set(requests.map((req) => (/\b(Ada|Bo)\b/.exec(req.input.rules.text) ?? [])[1]));
      expect(named.size).toBe(1);
      for (const name of named) if (name !== undefined) names.add(name);
    }
    // The role's own entry still reaches the model.
    expect(ownKnowledge).toBe(true);
    // Both assistants answered some of the twelve callers.
    expect([...names].sort()).toEqual(['Ada', 'Bo']);

    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    try {
      const rows = await (await stores.get(slug('studio'))).all<{ assistant: string; assistant_from: string }>(
        'select assistant, assistant_from from calls',
      );
      expect(rows).toHaveLength(12);
      for (const row of rows) {
        expect(['ada', 'bo']).toContain(row.assistant);
        expect(row.assistant_from).toBe('mix');
      }
    } finally {
      await stores.closeAll();
      await system.close();
    }
  });
  it('greets each call as the assistant it is recorded with, when the mix differs in voice (PANT-3386)', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    await ok(h, ['assistants', 'set', 'ada', '--name', 'Ada', '--voice-provider', 'openai', '--voice', 'alloy']);
    await ok(h, ['assistants', 'set', 'bo', '--name', 'Bo', '--voice-provider', 'openai', '--voice', 'coral']);
    await ok(h, [
      ...['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo'],
      ...['--pick', 'mix', '--weight', 'ada=1', '--weight', 'bo=1'],
    ]);
    await ok(h, ['settings', 'set', 'studio', 'recording.audio_default', 'false']);

    const llm = recordingModel([say('Thank you, I will pass that on.')]);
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

    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    onCleanup(async () => {
      await stores.closeAll();
      await system.close();
    });
    const store = await stores.get(slug('studio'));
    const greeted = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const contact = consoleContact(runtime.salt, `caller-v${i}`);
      // The pick is made before the first line, and asking again for the same caller gives the same one.
      const picked = await runtime.assistantFor({ contactId: contact.contactId });
      expect((await runtime.screening({ contactId: contact.contactId })).assistantPick?.assistant).toBe(picked);
      const live = await runtime.host.begin({ channelSessionRef: `voice-${i}`, contact });
      const name = /this is (Ada|Bo)\b/.exec(live.openingLine ?? '')?.[1];
      expect(name, live.openingLine).toBeDefined();
      if (name === undefined) continue;
      greeted.add(name);
      expect(picked).toBe(name.toLowerCase());
      await live.finish({ how: 'hangup' } as never);
      const rows = await store.all<{ assistant: string; assistant_from: string }>(
        'select assistant, assistant_from from calls where contact_id = ?',
        [contact.contactId],
      );
      expect(rows).toEqual([{ assistant: name.toLowerCase(), assistant_from: 'mix' }]);
    }
    expect([...greeted].sort()).toEqual(['Ada', 'Bo']);
  });
});
