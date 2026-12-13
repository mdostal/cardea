// The local voice glue (`cardea talk --voice` and the start hook): it starts the server and then the
// worker with exactly the environment each needs, binds a worker job in one of the receptionist's rooms
// to an engine conversation (greeting first, then the caller's turn answered by the engine), refuses a
// job in another receptionist's room, issues a loopback talk link, and stops the worker before the server.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { createSafetyFactories } from '../../../src/safety/factories.js';
import { baseConfig } from '../../screening/fixtures.js';

const FAKE = fileURLToPath(new URL('../../support/fake-livekit-pair.mjs', import.meta.url));
const SPEECH_KEY = 'sk-test-speech-key';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function isFree(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => server.close(() => resolve(true)));
  });
}

/** Three free ports in a row, below the ephemeral range so the link server's port 0 cannot take one. */
async function freePorts(): Promise<number> {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    if ((await isFree(port)) && (await isFree(port + 1)) && (await isFree(port + 2))) return port;
  }
}

interface Event {
  role: 'server' | 'worker';
  start?: boolean;
  term?: boolean;
  args?: string[];
  env?: string[];
  got?: { t: string; text?: string; id?: number };
}

function events(file: string): Event[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Event);
  } catch {
    return [];
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A wrapper the glue runs as the server binary or the node binary: it hands node the fake, the role and the room. */
function wrapper(dir: string, role: 'server' | 'worker', file: string, room: string): string {
  const path = join(dir, `${role}.sh`);
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${role} "${file}" "${room}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

async function start(room: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-local-voice-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'events.jsonl');
  const config = baseConfig();
  const safety = createSafetyFactories({ limits: defaultLimits, clock: { now: () => SCRIPT_EPOCH_MS } });
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () => config,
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
    const { voice, file } = await start('talk-example-0a1b2c3d');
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
