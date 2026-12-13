// `cardea talk <slug> --voice` (s1-livekit-runtime): it needs a slug, a config, a speech key from the
// environment and a livekit-server; it prints a loopback link, runs until stopped, and prints the
// outcome of each conversation on the page. The server and worker are the fakes in test/support.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LIVEKIT_SERVER_PINS } from '../../src/adapters/voice-runtime/livekit/pins.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { runTalkVoice, voiceServerBinary } from '../../src/operations/interactive/talk-voice.js';
import { binaryPath } from '../../src/tunnel/binary.js';
import { baseConfig } from '../screening/fixtures.js';
import { events, freePorts, until, wrapper } from '../support/fake-livekit.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-talk-voice-'));
  dirs.push(dir);
  return dir;
}

function configFile(dir: string): string {
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify(baseConfig()));
  return path;
}

describe('cardea talk --voice', () => {
  it('prints a loopback link and runs until stopped', async () => {
    const dir = scratch();
    const file = join(dir, 'events.jsonl');
    const lines: string[] = [];
    const stop = new AbortController();
    const run = runTalkVoice(
      { slug: 'example', config: configFile(dir) },
      {
        env: { OPENAI_API_KEY: 'sk-test-speech-key' },
        write: (line) => lines.push(line),
        signal: stop.signal,
        llm: scriptedLlm([{ say: 'Thanks. What is the project about?', action: null }]),
        serverBinary: wrapper(dir, 'server', file, '-'),
        nodeBinary: wrapper(dir, 'worker', file, 'talk-example-0a1b2c3d'),
        workerScript: 'worker.js',
        port: await freePorts(),
      },
    );
    await until(() => events(file).some((e) => e.got?.t === 'turn_done'));
    expect(lines[0]).toMatch(/^Open this link .*: http:\/\/127\.0\.0\.1:\d+\/talk\/example\?t=[\w-]+$/);
    stop.abort();
    await run;
    expect(
      events(file)
        .filter((e) => e.term)
        .map((e) => e.role),
    ).toEqual(['worker', 'server']);
  });

  it('needs a speech key from the environment', async () => {
    const dir = scratch();
    await expect(
      runTalkVoice(
        { slug: 'example', config: configFile(dir) },
        { env: {}, write: () => {}, signal: new AbortController().signal, serverBinary: '/bin/false' },
      ),
    ).rejects.toThrow(/OPENAI_API_KEY/);
  });

  it('finds the server binary', () => {
    const home = scratch();
    expect(() => voiceServerBinary({ CARDEA_LIVEKIT_SERVER: 'livekit-server' }, home)).toThrow(/absolute path/);
    expect(() => voiceServerBinary({}, home)).toThrow(/needs livekit-server .*CARDEA_LIVEKIT_SERVER/);
    const pinned = binaryPath(home, LIVEKIT_SERVER_PINS);
    mkdirSync(join(pinned, '..'), { recursive: true });
    writeFileSync(pinned, '');
    expect(voiceServerBinary({}, home)).toBe(pinned);
    expect(voiceServerBinary({ CARDEA_LIVEKIT_SERVER: pinned }, home)).toBe(pinned);
  });
});
