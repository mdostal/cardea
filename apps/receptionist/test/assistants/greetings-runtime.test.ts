// PANT-3657: greetings on stored roles. What the caller hears first is what the transcript keeps and what the model is
// told, the role decides which question is asked, and a role with nothing usable says its usual line. Invented text.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstNumberLimits } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { importIntoLibrary } from '../../src/character/library.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { mannerFolder } from '../support/manner.js';

const GREETINGS = [
  ...['--line', 'hello=Hi, {name} here.', '--line', 'hello=Hey, it is {name}.'],
  ...['--line', 'asks_who=Who am I speaking with?', '--line', 'offers_help=What do you need?'],
];

async function ok(h: SettingsHome, ...runs: string[][]): Promise<void> {
  for (const argv of runs) expect((await h.run(argv, { confirm: async () => true })).err, argv.join(' ')).toBe('');
}

async function open(h: SettingsHome, audience: 'outside' | 'inside', answeredBefore = false) {
  const { operatorSegments: _segments, greeting: _greeting, ...screening } = baseInput() as Record<string, unknown>;
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening } as never);
  // The bundled face with a note on how it greets.
  const folder = mannerFolder();
  const sheet = join(folder, 'character.yaml');
  writeFileSync(sheet, readFileSync(sheet, 'utf8').replace(/^persona:$/m, 'persona:\n  greeting: Greet with a pun.'));
  const imported = importIntoLibrary(h.home, folder, { adapter: 'character.local', source: 'test' });
  if (!imported.ok) throw new Error('import failed');
  await ok(
    h,
    ['assistants', 'set', 'pip', '--name', 'Pip', '--character', imported.character.id as string],
    ['roles', 'assign', 'studio', '--audience', audience, '--default', 'pip'],
    ['settings', 'set', 'studio', 'recording.audio_default', 'false'],
  );
  const llm = recordingModel([say('May I have your name?')]);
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
      ...(answeredBefore ? { answeredBefore } : {}),
    },
    limits: firstNumberLimits,
    llm,
  });
  onCleanup(() => runtime.close());
  let calls = 0;
  /** One whole call: the first line of the transcript and the rules the model was given. */
  const call = async (caller: string) => {
    calls += 1;
    const from = llm.requests.length;
    const contact = consoleContact(runtime.salt, caller);
    const live = await runtime.host.begin({ channelSessionRef: `call-${calls}`, contact });
    const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: 'Hello?', origin: 'party' }] };
    for await (const _event of live.handler(turn as never, live.signal));
    await live.finish({ how: 'hangup' } as never);
    const registry = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, registry);
    try {
      const store = await stores.get(slug('studio'));
      const first = await store.get<{ text: string }>(
        `select text from call_turns where role = 'assistant' and call_id =
           (select id from calls order by started_at desc, rowid desc limit 1) order by idx limit 1`,
      );
      return { first: first?.text, request: llm.requests[from], said: live.openingLine };
    } finally {
      await stores.closeAll();
      await registry.close();
    }
  };
  return { runtime, call };
}

it('greets one caller differently each time, with one line for the transcript and the model', async () => {
  const h = await settingsHome();
  const { call } = await open(h, 'outside');
  const usual = await call('caller-1');
  expect(usual.first).toMatch(/^Hello, this is Pip with /);
  expect(usual.request?.input.rules.text).toContain('Greeting style:');

  await ok(h, ['assistants', 'greetings', 'set', 'pip', ...GREETINGS]);
  const heard: (string | undefined)[] = [];
  for (let i = 0; i < 4; i += 1) {
    const { first, request, said } = await call('caller-1');
    expect(first).toMatch(/^(Hi, Pip here\.|Hey, it is Pip\.) Who am I speaking with\?$/);
    expect(first).not.toBe(heard.at(-1));
    heard.push(first);
    // What is said (or given to a model that speaks by itself) is the line of the transcript, and the model is told
    // no other way to greet.
    expect(said).toBe(first);
    expect(request?.input.rules.text).not.toContain('Greeting style:');
  }

  // Everything off: the usual line is back.
  await ok(h, ['assistants', 'greetings', 'set', 'pip', ...GREETINGS, '--kind-off', 'hello']);
  expect((await call('caller-1')).first).toBe(usual.first);
}, 180_000);

it('offers help in a role for the team', async () => {
  const h = await settingsHome();
  const { call } = await open(h, 'inside');
  await ok(h, ['assistants', 'greetings', 'set', 'pip', ...GREETINGS]);
  expect((await call('colleague')).first).toMatch(/^(Hi, Pip here\.|Hey, it is Pip\.) What do you need\?$/);
}, 180_000);

it('a phone line picks as it answers, and every later read takes that pick', async () => {
  const h = await settingsHome();
  const { runtime, call } = await open(h, 'outside', true);
  await ok(h, ['assistants', 'greetings', 'set', 'pip', ...GREETINGS]);
  const contact = consoleContact(runtime.salt, 'caller-2');
  // Nobody answered this caller through the desk: nothing is picked, so nothing is made up later.
  expect((await runtime.screening(contact)).greeting).not.toMatch(/^(Hi, Pip|Hey, it)/);
  const { greeting } = await runtime.answering(contact);
  expect(greeting).toMatch(/^(Hi, Pip here\.|Hey, it is Pip\.) Who/);
  expect((await call('caller-2')).first).toBe(greeting);
  const next = await runtime.answering(contact);
  expect(next.greeting).not.toBe(greeting);
}, 180_000);
