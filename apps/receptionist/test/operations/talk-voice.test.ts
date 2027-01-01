// `cardea talk <slug> --voice` (s1-livekit-runtime): it needs a slug, a config, a speech key from the
// environment and a livekit-server; it prints a loopback link, runs until stopped, and prints the
// outcome of each conversation on the page. The server and worker are the fakes in test/support.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LIVEKIT_SERVER_PINS } from '../../src/adapters/voice-runtime/livekit/pins.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { runTalkVoice, type VoiceServerSeams, voiceServerBinary } from '../../src/operations/interactive/talk-voice.js';
import { binaryPath } from '../../src/tunnel/binary.js';
import type { CloudflaredPins } from '../../src/tunnel/pins.js';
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

const SERVER = Buffer.from('#!/bin/sh\necho fake livekit-server\n');

/** A pinned release of `SERVER` on a fake network that answers with `body`. */
function release(body: Buffer = SERVER) {
  const hash = createHash('sha256').update(SERVER).digest('hex');
  const pins: CloudflaredPins = {
    ...LIVEKIT_SERVER_PINS,
    version: '9.9.9',
    url: (asset) => `https://downloads.invalid/${asset}`,
    assets: { 'linux-x64': { asset: 'livekit.bin', format: 'raw', assetSha256: hash, binarySha256: hash } },
  };
  const fetched: string[] = [];
  const lines: string[] = [];
  const seams: VoiceServerSeams = {
    platform: 'linux',
    arch: 'x64',
    pins,
    write: (line) => void lines.push(line),
    fetcher: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array(body));
    },
  };
  return { seams, pins, fetched, lines };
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
        env: { OPENAI_API_KEY: 'test-key-speech-key' },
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

  it('uses the server CARDEA_LIVEKIT_SERVER names, and then never fetches one', async () => {
    const home = scratch();
    const own = join(home, 'own-livekit-server');
    writeFileSync(own, '');
    const { seams, fetched } = release();
    expect(await voiceServerBinary({ CARDEA_LIVEKIT_SERVER: own }, home, seams)).toBe(own);
    await expect(voiceServerBinary({ CARDEA_LIVEKIT_SERVER: 'livekit-server' }, home, seams)).rejects.toThrow(
      /absolute path/,
    );
    await expect(voiceServerBinary({ CARDEA_LIVEKIT_SERVER: `${own}-gone` }, home, seams)).rejects.toThrow(
      /no livekit-server at/,
    );
    expect(fetched).toEqual([]);
  });

  it('fetches the pinned server once, says so, and replaces a file that is not the pinned one', async () => {
    const home = scratch();
    const { seams, fetched, lines, pins } = release();
    const path = await voiceServerBinary({}, home, seams);
    expect(path).toBe(binaryPath(home, pins));
    expect(readFileSync(path)).toEqual(SERVER);
    expect(fetched).toEqual([pins.url('livekit.bin')]);
    expect(lines).toEqual([
      'Downloading livekit-server 9.9.9, the local voice server; this happens once.',
      `It matches its SHA-256 and is at ${path}.`,
    ]);
    expect(await voiceServerBinary({}, home, seams)).toBe(path);
    expect(fetched).toHaveLength(1);
    expect(lines).toHaveLength(2);

    writeFileSync(path, 'something else');
    await voiceServerBinary({}, home, seams);
    expect(readFileSync(path)).toEqual(SERVER);
    expect(fetched).toHaveLength(2);
  });

  it('installs nothing when the download is not the pinned release', async () => {
    const home = scratch();
    const { seams, pins } = release(Buffer.from('tampered'));
    await expect(voiceServerBinary({}, home, seams)).rejects.toThrow(
      /does not match its pinned SHA-256, so nothing was installed\. .*CARDEA_LIVEKIT_SERVER/,
    );
    expect(existsSync(binaryPath(home, pins))).toBe(false);
  });

  it('fetches nothing on a platform without a release, and names the other way', async () => {
    const { seams, fetched } = release();
    await expect(voiceServerBinary({}, scratch(), { ...seams, platform: 'darwin', arch: 'arm64' })).rejects.toThrow(
      /no pinned release asset for darwin-arm64.*CARDEA_LIVEKIT_SERVER/,
    );
    expect(fetched).toEqual([]);
    expect(Object.keys(LIVEKIT_SERVER_PINS.assets)).toEqual(['linux-x64', 'linux-arm64', 'win32-x64']);
  });

  it('Ctrl-C ends a download', async () => {
    const stop = new AbortController();
    const { seams } = release();
    const hanging = voiceServerBinary({}, scratch(), {
      ...seams,
      signal: stop.signal,
      fetcher: (_url, { signal }) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))),
    });
    stop.abort();
    await expect(hanging).rejects.toThrow(/failed: stopped/);
  });
});
