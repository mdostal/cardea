// PANT-3656: on a stored role, the assistant that answers brings the manner of the character it wears into the rules
// the model is given, whatever tone and bio were typed for it.
import { firstNumberLimits } from '@cardea/conversation';
import { expect, it } from 'vitest';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { importIntoLibrary } from '../../src/character/library.js';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { characterPartLines } from '../../src/screening/character-part.js';
import { say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { MANNER, mannerFolder } from '../support/manner.js';

it('a call answered by an assistant with a typed tone and a one-word bio still has the whole manner', async () => {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  const imported = importIntoLibrary(h.home, mannerFolder(), { adapter: 'character.local', source: 'test' });
  if (!imported.ok) throw new Error('import failed');
  for (const argv of [
    [
      ...['assistants', 'set', 'pip', '--name', 'Pip', '--character', imported.character.id as string],
      ...['--tone', 'plain and brief', '--bio', 'Receptionist'],
    ],
    ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'pip'],
    ['settings', 'set', 'studio', 'recording.audio_default', 'false'],
  ])
    expect((await h.run(argv, { confirm: async () => true })).err, argv.join(' ')).toBe('');

  const llm = recordingModel([say('May I have your name?')]);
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
    channelSessionRef: 'call-1',
    contact: consoleContact(runtime.salt, 'caller-1'),
  });
  const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: 'Hello?', origin: 'party' }] };
  for await (const _event of live.handler(turn as never, live.signal));
  const rules = llm.requests[0]?.input.rules.text ?? '';
  await live.finish({ how: 'hangup' } as never);

  expect(rules).toContain('Tone: plain and brief');
  expect(rules).toContain('Persona: Receptionist');
  expect(rules).toContain(characterPartLines(MANNER, true).join('\n'));
}, 60_000);
