import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { TEST_HOME_MARKER } from '../../src/testing/pack.js';
import { parseFrames } from '../events-stream/support.js';
import { signInBrowser } from '../support/browser-session.js';
import { freePorts } from '../support/fake-livekit.js';
import { fakeSpeech, SPEECH_KEY } from '../support/fake-speech.js';
import { freePort } from '../support/free-port.js';
import { fetchFakeServer, stubModelServer } from '../support/pack-servers.js';
import { cleanups, runCli, SLUG, scratchDir, spawnStart, track } from './binary-rig.js';

it.each(['start', 'talk'])(
  'PANT-2784: setup and %s serve a voice turn with no inherited environment',
  async (command) => {
    const home = scratchDir('cardea-voice-home-');
    const dir = scratchDir('cardea-voice-input-');
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const text = 'I need a quote for a design project.';
    const reply = 'What is your project deadline?';
    const model = track(await stubModelServer());
    let release!: (room: string) => void;
    const job = new Promise<string>((resolve) => {
      release = resolve;
    });
    const speech = fakeSpeech();
    const api = track(
      await fetchFakeServer(async (url, init) => {
        if (new URL(url).pathname === '/job') return Response.json({ room: await job, text });
        return speech.fetch(url, init);
      }, 'https://api.openai.com'),
    );
    const binary = join(dir, 'server');
    const script = fileURLToPath(new URL('../support/pack-voice.mjs', import.meta.url));
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${script}" server ${new URL(api.url).port} "$@"\n`, {
      mode: 0o700,
    });
    const key = join(dir, 'key');
    writeFileSync(key, SPEECH_KEY, { mode: 0o600 });
    const answers = join(dir, 'answers.yaml');
    writeFileSync(
      answers,
      `slug: studio
brand: Example Studio
blurb: Design consulting.
adapters.llm: llm.openai-compatible
llm.openai-compatible.baseUrl: "${model.url}/v1"
llm.openai-compatible.model: llama3.2
screening.fit_criteria: Has a design project
forward.number: "+442079460123"
forward.label: Studio desk
recording.audio_default: false
reach.phone: false
reach.browser_voice: true
voice_runtime.livekit.stt_provider: openai
voice_runtime.livekit.tts_voice: coral
voice_runtime.livekit.OPENAI_API_KEY_FILE: "${key}"
voice_runtime.livekit.serverBinary: "${binary}"
`,
      { mode: 0o600 },
    );
    const pack = join(dir, 'pack.json');
    writeFileSync(pack, JSON.stringify({ v: 1, voicePort: await freePorts() }));
    const config = scratchDir('cardea-voice-config-');
    const env = {
      CARDEA_HOME: home,
      CARDEA_TEST_PACK: pack,
      CARDEA_PORT: String(await freePort()),
      XDG_CONFIG_HOME: config,
    };
    const setup = await runCli(['setup', '--answers', answers], env, false);
    expect(setup.code, setup.err + setup.out).toBe(0);
    const service = spawnStart(env, false, command === 'start' ? ['start'] : ['talk', SLUG, '--voice']);
    const pattern = /http:\/\/127\.0\.0\.1:\d+\/talk\/studio\?t=[\w-]+/;
    await expect.poll(() => service.output(), { timeout: 30000 }).toMatch(pattern);
    const link = pattern.exec(service.output())?.[0] ?? '';
    // The Cardea this test runs is listed in its own account folder, never in the person's (PANT-3701).
    if (command === 'start') {
      expect(readFileSync(join(config, 'cardea', 'installs.json'), 'utf8')).toContain(`127.0.0.1:${env.CARDEA_PORT}/`);
    }
    const subscribe = async () => {
      const browser = await signInBrowser({ operatorUrl: `http://127.0.0.1:${env.CARDEA_PORT}`, h: { home } });
      expect((await browser.call('talk.voice', { slug: SLUG })).body.data).toEqual({
        configured: true,
        heard_by: 'openai',
      });
      const stream = await browser.stream(SLUG);
      expect(stream.status).toBe(200);
      if (!stream.body) throw new Error('missing event stream');
      const reader = stream.body.getReader();
      cleanups.push(() => reader.cancel());
      return reader;
    };
    const reader = command === 'start' ? await subscribe() : undefined;
    const page = await fetch(link);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect((await fetch(link)).status).toBe(403);
    const token = /"accessToken":"([^"]+)"/.exec(html)?.[1] ?? '';
    const room = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()).video.room;
    model.script([{ say: reply, action: null, facts: {} }]);
    release(room);
    await expect
      .poll(() => speech.requests, { timeout: 20000 })
      .toContainEqual(
        expect.objectContaining({
          authorization: `Bearer ${SPEECH_KEY}`,
          body: expect.objectContaining({ input: reply, voice: 'coral' }),
        }),
      );
    expect(JSON.stringify(model.asked)).toContain(text);
    expect(service.output() + html).not.toContain(SPEECH_KEY);
    if (!reader) return;
    let frames = '';
    const deadline = AbortSignal.timeout(15000);
    deadline.addEventListener('abort', () => void reader.cancel(), { once: true });
    while (!frames.includes(reply)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      frames += Buffer.from(chunk.value).toString();
    }
    // The greeting also produces reply.spoken. Match the model response to the caller's own turn.
    const events = parseFrames(frames)
      .filter((f) => f.event && f.data.length)
      .map((f) => ({ event: f.event, ...JSON.parse(f.data.join('')) }));
    const started = events.find((e) => e.event === 'session.started');
    expect(started?.sessionId).toBeTruthy();
    expect(events.filter((e) => e.sessionId === started.sessionId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: 'turn.heard',
          untrusted: expect.objectContaining({ text: expect.objectContaining({ text }) }),
        }),
        expect.objectContaining({
          event: 'reply.spoken',
          untrusted: expect.objectContaining({ text: expect.objectContaining({ text: reply }) }),
        }),
      ]),
    );
    expect(frames).not.toContain(SPEECH_KEY);
  },
  120000,
);
