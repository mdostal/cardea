// The answering switches through the real composition: the operations change them, and the runtime
// `cardea start` and `cardea talk` open reads them, from the receptionist's own file.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSqliteGraphStorage } from '../../src/adapters/memory/builtin/index.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { hostScriptedLines } from '../../src/channels/host.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { HOURS, HOURS_QUESTION, HOURS_TEXT, say } from './support.js';

const person = { confirm: async () => true };

describe('answering in the running receptionist', () => {
  it('follows the stored switches', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');
    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    await createSqliteGraphStorage(await stores.get(slug('studio'))).putNode({
      ...HOURS,
      props: {},
      provenance: 'operator',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    await stores.closeAll();
    await system.close();

    const llm = recordingModel([say('Weekdays from nine to five, with a money back guarantee.')]);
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

    /** Asks the opening hours in a new session; what the model was given and what was said. */
    const ask = async () => {
      const live = await runtime.host.begin({
        channelSessionRef: 'test',
        contact: consoleContact(runtime.salt, 'caller'),
      });
      const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: HOURS_QUESTION, origin: 'party' }] };
      let said = '';
      for await (const event of live.handler(turn as never, live.signal)) {
        if (event.type === 'reply')
          said += event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
      }
      // Read before the session ends: its summary is another call of the same model.
      const given = llm.requests.at(-1)?.input.context ?? [];
      await live.finish({ how: 'hangup' } as never);
      return { said, memory: given.flatMap((p) => (p.origin === 'memory' && p.type === 'text' ? [p.text] : [])) };
    };

    expect((await ask()).memory).toEqual([]);
    const set = ['settings', 'set', 'studio'];
    const rules = ['settings', 'rules', 'set', 'studio', 'answers'];
    expect((await h.run([...set, 'type', 'full'], person)).err).toBe('');
    expect((await h.run([...rules, '--never-say', 'money back'], person)).err).toBe('');
    expect((await h.run([...set, 'level', 'responding'], person)).err).toBe('');
    // The never-say list holds already; the knowledge still waits for the last switch.
    const refusal = hostScriptedLines(await runtime.screening()).refusal;
    expect(await ask()).toEqual({ said: refusal, memory: [] });
    expect((await h.run([...set, 'response_rules.may_respond', 'true'], person)).err).toBe('');
    expect(await ask()).toEqual({ said: refusal, memory: [HOURS_TEXT] });
  });
});
