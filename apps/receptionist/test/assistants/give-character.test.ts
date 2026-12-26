// PANT-3380 (s20-give-to-assistant): the Characters screen gives an assistant a character. The browser
// only asks: `assistants.set` from a signed-in page waits for `cardea approve`, and the assistant is
// unchanged until then. Calls that start after the approval wear the new character; a call already set up
// keeps the one it started with (D108). Invented text only.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { readAssistants, writeAssistant, writePairing } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { cliServices, storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { operations } from '../../src/operations/index.js';
import { runApprove } from '../../src/operations/interactive/approvals.js';
import { say } from '../answers/support.js';
import { exchange, pair, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';

/** `studio` answers with Ada, who wears the default character; `annex` holds a second character, Example. */
async function studio(): Promise<{ h: SettingsHome; example: string }> {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  await h.add('annex');
  importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), { adapter: 'default', source: 'default' });
  const dir = join(h.home, 'example');
  mkdirSync(dir);
  copyFileSync(join(defaultCharacterDir(), 'idle.png'), join(dir, 'idle.png'));
  writeFileSync(
    join(dir, 'character.yaml'),
    `format_version: 1
name: Example
states: {idle: idle.png}
persona: {tone: Bright and quick}
`,
  );
  const imported = importCharacterFromFolder(h.home, 'annex', dir, { adapter: 'character.local', source: 'local' });
  if (!imported.ok || imported.character.id === null) throw new Error('fixture failed');
  await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: 'default' });
  await writePairing(h.home, { role: 'studio', audience: 'outside', defaultAssistant: 'ada', allowed: [] });
  return { h, example: imported.character.id };
}

/** The browser confirms Example for Ada, as the Characters screen sends it: every other field as it was. */
async function askFromTheBrowser(h: SettingsHome, character: string) {
  const server = uiServer(h.home);
  const { token } = await signIn(server, h.home);
  const response = await server.inject({
    method: 'POST',
    url: '/api/v1/operations/assistants.set',
    headers: { authorization: `Bearer ${token}` },
    payload: { assistant: 'ada', name: 'Ada', character },
  });
  return { server, token, response };
}

async function approve(h: SettingsHome, id: string): Promise<string> {
  const out: string[] = [];
  await runApprove(
    id,
    { home: h.home },
    {
      registry: operations,
      services: cliServices(),
      env: {},
      isTerminal: true,
      stdout: (text) => out.push(text),
      stderr: () => {},
      setExitCode: () => {},
      ask: async (question) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
    },
  );
  return out.join('');
}

const ada = async (h: SettingsHome) => (await readAssistants(h.home)).assistants.find((a) => a.slug === 'ada');

describe('giving a character to an assistant from the browser (PANT-3380)', () => {
  it('S20.70 creates a pending approval and changes nothing until cardea approve', async () => {
    const { h, example } = await studio();
    const { server, token, response } = await askFromTheBrowser(h, example);
    expect(response.statusCode, response.body).toBe(202);
    const id = response.json().data.pending_approval.id as string;
    expect((await ada(h))?.character).toBe('default');

    // What the person approves names the character and every field the change stores.
    const looked = await server.inject({
      method: 'POST',
      url: '/api/v1/ui/approval',
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
      payload: { id, decision: 'show' },
    });
    expect(looked.json()).toEqual({
      summary: expect.stringContaining(`wearing character ${example}`),
      details: ['Name: "Ada"', `Character: ${example}`, 'Meeting name: "Ada (AI assistant)"'],
      terminal_only: false,
      // Giving a character takes no key (PANT-3412).
      keys: [],
      // Asked in the browser, so the person sees who asked (PANT-3542).
      asked_by: 'ui',
    });

    // A session paired for one receptionist does not hold the install: it may not even ask.
    const { code } = await pair(h.home, '--receptionist', 'annex');
    const other = (await exchange(server, { code })).json().token as string;
    const refused = await server.inject({
      method: 'POST',
      url: '/api/v1/operations/assistants.set',
      headers: { authorization: `Bearer ${other}` },
      payload: { assistant: 'ada', name: 'Ada', character: example },
    });
    expect(refused.statusCode).toBe(403);

    await approve(h, id);
    expect(await ada(h)).toMatchObject({ name: 'Ada', character: example, personality: {} });
  });

  it('S20.71 keeps the character of a call in progress and gives the next call the new one', async () => {
    const { h, example } = await studio();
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
      llm: recordingModel([say('Hello, how can I help?')]),
      warn: () => {},
    });
    onCleanup(() => runtime.close());

    const inProgress = await runtime.screening();
    expect(inProgress.characterPersona?.tone).toBe('Calm, clear and helpful');
    const { response } = await askFromTheBrowser(h, example);
    await approve(h, response.json().data.pending_approval.id);

    // The call set up before the approval goes on as it started.
    expect(inProgress.assistantName).toBe('Ada');
    expect(inProgress.characterPersona?.tone).toBe('Calm, clear and helpful');
    const next = await runtime.screening();
    expect(next.assistantName).toBe('Ada');
    expect(next.characterPersona?.tone).toBe('Bright and quick');
  });
});
