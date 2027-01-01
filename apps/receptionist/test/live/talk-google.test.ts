// PANT-3420: Talk by voice on the Google key a receptionist already has, through the running service: no local
// voice pair, a signed-in browser's socket, the stored receptionist with a scripted model, and a fake listener and
// voice in place of Google's. The key stays in the service.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as googleStream from '../../src/adapters/tts/google-stream.js';
import type { StreamingStt } from '../../src/contracts/meeting.js';
import { signInBrowser } from '../support/browser-session.js';
import { MODEL_KEY, SLUG, SPEECH_KEY } from '../support/fake-providers.js';
import { type LivePhone, livePhone, until } from '../support/live-phone.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

const KEY = 'google-test-key-not-real';
let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

function google() {
  const heard = { samples: 0, keys: [] as string[], names: [] as string[], say: (_text: string) => {} };
  const spoken: string[] = [];
  const speech: TtsAdapter = {
    id: 'tts.google',
    formats: ['wav'],
    maxChars: 2000,
    speak: async () => {
      throw new Error('streams');
    },
    async *stream({ text }) {
      spoken.push(text);
      yield Buffer.alloc(4800, 1);
    },
  };
  const listening = (key: { reveal(): string }, ...names: string[]): StreamingStt => {
    heard.keys.push(key.reveal());
    heard.names = names;
    return (final) => {
      heard.say = final;
      return {
        push: (samples) => {
          heard.samples += samples.length;
        },
        close: () => {},
      };
    };
  };
  return { heard, spoken, seam: { speech, listening } };
}

const withKey = async (h: { home: string }) =>
  appendFileSync(
    join(h.home, SECRETS_FILE),
    `\nCARDEA_SECRET__${SLUG.toUpperCase().replaceAll('-', '_H')}__STT_PGOOGLE__API_KEY=${KEY}\n`,
  );

it('talks by voice on the Google key: greeting, a turn, an answer, and a stored call', async () => {
  const fake = google();
  phone = await livePhone({ talkGoogle: fake.seam, afterInit: withKey });
  const p = phone;
  const browser = await signInBrowser(p);
  expect((await browser.call('talk.voice', { slug: SLUG })).body.data).toEqual({
    configured: true,
    heard_by: 'google',
  });
  const end = { type: 'end', reason: 'no_fit' } as const;
  p.h.script([
    { say: 'Which color should I mention?', action: end },
    { say: 'Thank you, Riley.', action: end },
  ]);

  const origin = new URL(p.operatorUrl).origin;
  const socket = new WebSocket(`${origin.replace('http', 'ws')}/api/v1/ui/voice`, {
    headers: { origin, 'sec-fetch-site': 'same-origin' },
  });
  const notices: { t: string; id?: string }[] = [];
  let audio = 0;
  socket.on('message', (data: Buffer, binary: boolean) => {
    if (binary) audio += data.byteLength;
    else notices.push(JSON.parse(data.toString()));
  });
  await new Promise((resolve) => socket.once('open', resolve));
  socket.send(JSON.stringify({ t: 'start', token: browser.token, receptionist: SLUG }));
  await until(async () => audio > 0);
  const id = notices[0]?.id as string;
  expect(notices).toEqual([{ t: 'session', id }]);
  expect(fake.heard.keys).toEqual([KEY]);
  expect(fake.heard.names).toEqual([]);
  expect(fake.spoken.length).toBeGreaterThan(0);

  socket.send(Buffer.alloc(640, 5));
  await until(async () => fake.heard.samples > 0);
  const greeting = audio;
  fake.heard.say('Hello, this is Riley Sample.');
  await until(async () => fake.spoken.includes('Which color should I mention?') && audio > greeting);
  expect(notices).toHaveLength(1);
  const samples = fake.heard.samples;
  socket.send(Buffer.alloc(640, 5));
  await until(async () => fake.heard.samples > samples);
  const closed = new Promise((resolve) => socket.once('close', resolve));
  fake.heard.say('Blue for the kite, please.');
  await until(async () => fake.spoken.includes('Thank you, Riley.'));

  await closed;
  await until(async () => (await browser.call('calls.list', { slug: SLUG })).body.data.calls[0]?.ended_at != null);
  const shown = await browser.call('calls.show', { slug: SLUG, id });
  const events = await browser.call('calls.events', { slug: SLUG, call_id: id });
  expect(events.body.data.events).toEqual(
    expect.arrayContaining(
      [1, 2].map((turn) =>
        expect.objectContaining({
          type: 'runtime.signal',
          data: { signal: 'reply_delay', turn, ms: expect.any(Number) },
        }),
      ),
    ),
  );
  expect(shown.body.data.call).toMatchObject({ channel_id: 'channel.local', path: 'browser_voice' });
  expect(JSON.stringify(shown.body.untrusted)).toContain('Hello, this is Riley Sample.');
  expect(JSON.stringify([shown.body, notices]) + p.h.printed()).not.toContain(KEY);
});

it('without a Google key it still says what voice needs', async () => {
  phone = await livePhone({ talkGoogle: google().seam });
  const browser = await signInBrowser(phone);
  expect((await browser.call('talk.voice', { slug: SLUG })).body.data).toMatchObject({ configured: false });
});

it('speaks each answering assistant on one Google listening key and falls back without an OpenAI key', async () => {
  const voices: string[] = [];
  const samples = vi.spyOn(googleStream, 'googleSpeechSamples').mockImplementation(async function* (opts) {
    voices.push(opts.voice);
    yield Buffer.alloc(4800, 1);
  });
  try {
    phone = await livePhone({
      talkGoogle: { listening: google().seam.listening },
      afterInit: async (h) => {
        // No OpenAI key at all: the model's own key would do for its speech too (PANT-3532).
        const file = join(h.home, SECRETS_FILE);
        const kept = readFileSync(file, 'utf8')
          .split('\n')
          .filter((one) => !one.includes(MODEL_KEY) && !one.includes(SPEECH_KEY));
        writeFileSync(file, kept.join('\n'));
        await withKey(h);
      },
    });
    const browser = await signInBrowser(phone);
    const origin = new URL(phone.operatorUrl).origin;
    for (const [name, provider, voice, expected] of [
      ['ada', 'google', 'Puck', 'Puck'],
      ['bo', 'google', 'Charon', 'Charon'],
      ['cy', 'openai', 'nova', 'Kore'],
    ] as const) {
      for (const argv of [
        ['assistants', 'set', name, '--name', name, '--voice-provider', provider, '--voice', voice],
        ['roles', 'assign', SLUG, '--audience', 'outside', '--default', name],
      ]) {
        const result = await phone.h.run(argv, { confirm: true });
        expect(result.exitCode, result.err).toBe(0);
      }
      voices.length = 0;
      const socket = new WebSocket(`${origin.replace('http', 'ws')}/api/v1/ui/voice`, {
        headers: { origin, 'sec-fetch-site': 'same-origin' },
      });
      try {
        await new Promise((resolve) => socket.once('open', resolve));
        socket.send(JSON.stringify({ t: 'start', token: browser.token, receptionist: SLUG }));
        await until(async () => voices.length > 0);
        expect(voices[0]).toBe(expected);
        socket.send(JSON.stringify({ t: 'end' }));
        await new Promise((resolve) => socket.once('close', resolve));
      } finally {
        socket.terminate();
      }
    }
  } finally {
    samples.mockRestore();
  }
});
