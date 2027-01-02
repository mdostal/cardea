// The local voice glue (`cardea talk --voice` and the start hook): it starts the server and then the
// worker with exactly the environment each needs, binds a worker job in one of the receptionist's rooms
// to an engine conversation (greeting first, then the caller's turn answered by the engine), refuses a
// job in another receptionist's room, issues a loopback talk link, and stops the worker before the server.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultLimits } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveKitSettingsSchema } from '../../../src/adapters/voice-runtime/livekit/descriptor.js';
import {
  type LocalVoice,
  localVoiceContact,
  serverConfigBody,
  startLocalVoice,
} from '../../../src/adapters/voice-runtime/livekit/local.js';
import { createConversationHost } from '../../../src/channels/host.js';
import { SCRIPT_EPOCH_MS, scriptedLlm } from '../../../src/channels/scripted.js';
import type { CallOutcome } from '../../../src/contracts/index.js';
import { browserRoomVoice } from '../../../src/core/stored-voice.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import { baseConfig } from '../../screening/fixtures.js';
import { settingsHome } from '../../settings/helpers.js';
import { type Event, events, freePorts, until, wrapper } from '../../support/fake-livekit.js';

const SPEECH_KEY = 'test-key-speech-key';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function start(room: string, pick?: { assistant: string; roomVoice: ReturnType<typeof browserRoomVoice> }) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-local-voice-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'events.jsonl');
  const config = baseConfig();
  const safety = createSafetyFactories({ limits: defaultLimits, clock: { now: () => SCRIPT_EPOCH_MS } });
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () =>
      pick ? { ...config, assistantPick: { assistant: pick.assistant, from: 'mix' as const } } : config,
    llm: async () => scriptedLlm([{ say: 'Thanks. What is the project about?', action: null }]),
    clock: { now: () => SCRIPT_EPOCH_MS },
    newId: () => `voice-${++nextId}`,
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
  });
  const outcomes: CallOutcome[] = [];
  const voice: LocalVoice = await startLocalVoice({
    slug: 'example',
    ...(pick && { roomVoice: pick.roomVoice }),
    host,
    salt: 'test-salt',
    settings: LiveKitSettingsSchema.parse({}),
    serverBinary: wrapper(dir, 'server', file, room),
    nodeBinary: wrapper(dir, 'worker', file, room),
    workerScript: 'worker.js',
    speechKey: SPEECH_KEY,
    port: await freePorts(),
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  cleanup.push(() => voice.stop());
  return { voice, file, outcomes };
}

describe('local voice', () => {
  it('server config binds loopback only', () => {
    expect(serverConfigBody(7880)).toBe(
      [
        'port: 7880',
        'bind_addresses: ["127.0.0.1"]',
        'rtc:',
        '  tcp_port: 7881',
        '  udp_port: 7882',
        '  use_external_ip: false',
        '  node_ip: 127.0.0.1',
      ].join('\n'),
    );
  });

  it('the page contact is claimed and opaque', () => {
    const contact = localVoiceContact('test-salt');
    expect(contact.assurance).toBe('claimed');
    expect(contact.contactId).toMatch(/^ct_[0-9a-f]{24}$/);
    expect(localVoiceContact('other-salt').contactId).not.toBe(contact.contactId);
  });

  it('a worker job talks to the engine through the host', async () => {
    const { voice, file, outcomes } = await start('talk-example-0a1b2c3d');
    await until(() => events(file).some((e) => e.got?.t === 'turn_done'));

    const all = events(file);
    const server = all.find((e) => e.role === 'server' && e.start);
    const worker = all.find((e) => e.role === 'worker' && e.start);
    expect(all.indexOf(server as Event)).toBeLessThan(all.indexOf(worker as Event));
    expect(server?.args?.slice(0, 2)).toEqual(['--dev', '--config-body']);
    // Each child gets exactly what it needs; the speech key goes to the worker only.
    expect(server?.env).toContain('LIVEKIT_KEYS');
    expect(server?.env).not.toContain('OPENAI_API_KEY');
    expect(worker?.args).toEqual(['worker.js', 'start']);
    expect(worker?.env).toEqual(
      expect.arrayContaining([
        'CARDEA_ENDPOINTING_MS',
        'CARDEA_STT_MODEL',
        'CARDEA_TTS_MODEL',
        'CARDEA_TTS_VOICE',
        'CARDEA_VOICE_LINK_KEY',
        'CARDEA_VOICE_LINK_PORT',
        'LIVEKIT_API_KEY',
        'LIVEKIT_API_SECRET',
        'LIVEKIT_URL',
        'OPENAI_API_KEY',
      ]),
    );

    const got = all.filter((e) => e.role === 'worker' && e.got).map((e) => e.got);
    // The opening line is spoken first, then the engine's answer to the caller's turn.
    expect(got[0]).toEqual({ t: 'say', text: expect.any(String) });
    expect(
      got
        .filter((m) => m?.t === 'chunk' && m.id === 0)
        .map((m) => m?.text)
        .join(''),
    ).toContain('What is the project about?');

    expect(voice.link()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/talk\/example\?t=[\w-]+$/);

    await voice.stop();
    expect(outcomes).toHaveLength(1);
    const order = events(file)
      .filter((e) => e.term)
      .map((e) => e.role);
    expect(order).toEqual(['worker', 'server']);
    await expect(voice.ended).resolves.toEqual({ reason: 'stopped' });
  });

  it("a job in another receptionist's room is refused", async () => {
    const { file } = await start('talk-other-0a1b2c3d');
    await until(() => events(file).some((e) => e.role === 'worker' && e.start));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events(file).filter((e) => e.got)).toEqual([]);
  });
});

it('sends the answering assistant’s voice to each room before the greeting on one install', async () => {
  const h = await settingsHome();
  const run = async (...argv: string[]) => {
    const result = await h.run(argv, { confirm: async () => true });
    expect(result.err).toBe('');
  };
  await run('assistants', 'set', 'ada', '--name', 'Ada', '--voice-provider', 'openai', '--voice', 'nova');
  await run('assistants', 'set', 'bo', '--name', 'Bo', '--voice-provider', 'openai', '--voice', 'echo');
  await run('roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo');
  const roomVoice = browserRoomVoice(h.home, 'studio', 'openai');
  for (const [assistant, voice] of [
    ['ada', 'nova'],
    ['bo', 'echo'],
  ] as const) {
    const { file } = await start('talk-example-' + assistant, { assistant, roomVoice });
    await until(() => events(file).some((e) => e.got?.t === 'say'));
    expect(
      events(file)
        .flatMap((e) => (e.got ? [e.got] : []))
        .slice(0, 2),
    ).toEqual([
      { t: 'voice', voice },
      { t: 'say', text: expect.any(String) },
    ]);
  }
  expect(await roomVoice('unknown')).toBeUndefined();
  expect(await browserRoomVoice(h.home, 'studio', 'openai-compatible')('bo')).toBeUndefined();
});
