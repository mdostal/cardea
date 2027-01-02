import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Secret } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { meetingEars } from '../../src/adapters/channel/meet-browser/ears.js';
import { googleListening } from '../../src/adapters/stt/google.js';
import { meetingClock } from '../meetings/rig.js';

it.each(['final', 'close', 'refuse'])('Google listening with a real loopback socket: %s', async (action) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, verifyClient: () => action !== 'refuse' });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  const deliver = vi.fn();
  const report = vi.fn();
  const ears = meetingEars(meetingClock(), deliver, vi.fn(), report, vi.fn());
  const frames: string[] = [];
  server.on('connection', (socket, request) => {
    expect(request.headers['x-goog-api-key']).toBe('test-key');
    socket.on('message', (data) => {
      frames.push(data.toString());
      if (frames.length === 1) socket.send(JSON.stringify({ setupComplete: {} }));
      else {
        socket.send(JSON.stringify({ serverContent: { interimInputTranscription: { text: 'wrong' } } }));
        if (action === 'close') socket.close();
        else {
          // One sentence in two messages, with the notice that the socket will close, is still one turn.
          socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Hi' } } }));
          socket.send(JSON.stringify({ goAway: { timeLeft: '10s' } }));
          socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: ' Ada' } } }));
          socket.send(JSON.stringify({ voiceActivity: { type: 'ACTIVITY_END' } }));
        }
      }
    });
  });
  try {
    ears.start(googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`));
    ears.frame({ id: 1, name: 'Guest', at: 1000, audio: Buffer.alloc(1024, 8).toString('base64') });
    ears.captions([{ speaker: 'Guest', text: 'Hi Aida' }]);
    expect(deliver).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1), { timeout: 4000 });
    if (action === 'final') {
      expect(frames.join('')).not.toContain('test-key');
      expect(JSON.parse(frames[0] ?? '')).toMatchObject({
        setup: {
          model: 'models/gemini-3.5-transcribe-live',
          inputAudioTranscription: { customVocabulary: [] },
          realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 400 } },
        },
      });
      const audio = JSON.parse(frames[1] ?? '').realtimeInput.audio;
      expect(audio.mimeType).toBe('audio/pcm;rate=24000');
      expect(Buffer.from(audio.data, 'base64')).toHaveLength(1024);
      expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hi Ada', speaker: 'Guest' }));
      expect(report).not.toHaveBeenCalled();
    } else {
      expect(report).toHaveBeenCalledExactlyOnceWith({ fallback: 'stt_failed' });
      expect(deliver).toHaveBeenCalledWith({ text: 'Hi Aida', speaker: 'Guest' });
      ears.captions([{ speaker: 'Guest', text: 'Next' }]);
      expect(deliver).toHaveBeenCalledTimes(2);
    }
  } finally {
    ears.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it.each([
  ['My number is 555', ' 0100.'],
  ['I wondered IF,', ' you paint kites.'],
  ['I have paper and', ' string.'],
  ['I wanted to', ' fly.'],
  ['I called because', ' it broke.'],
])('Google listening keeps two parts together after %s', async (first, rest) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  const said = (text: string) => JSON.stringify({ serverContent: { inputTranscription: { text } } });
  const voice = (type: string) => JSON.stringify({ voiceActivity: { type } });
  server.on('connection', (socket) => {
    socket.once('message', () => {
      socket.send(JSON.stringify({ setupComplete: {} }));
      for (const line of [said(first), voice('ACTIVITY_END'), voice('ACTIVITY_START')]) socket.send(line);
      setTimeout(() => {
        for (const line of [said(rest), voice('ACTIVITY_END')]) socket.send(line);
      }, 1500);
    });
  });
  const final = vi.fn();
  const failed = vi.fn();
  const stream = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`)(final, failed);
  try {
    await vi.waitFor(() => expect(final).toHaveBeenCalled(), { timeout: 10_000 });
    expect(final.mock.calls).toEqual([[first + rest]]);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    stream.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it('Google listening tells the words so far once the voice goes quiet, before the turn is final (PANT-3435)', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  const said = (text: string) => JSON.stringify({ serverContent: { inputTranscription: { text } } });
  let sockets = 0;
  let end = () => {};
  let late = () => {};
  server.on('connection', (socket) => {
    sockets++;
    let audio = 0;
    socket.on('message', () => {
      audio++;
      if (audio === 1) socket.send(JSON.stringify({ setupComplete: {} }));
      if (audio === 2) for (const line of [said('Hi'), said(' Ada')]) socket.send(line);
    });
    late = () => socket.send(said(' here'));
    end = () => socket.send(JSON.stringify({ voiceActivity: { type: 'ACTIVITY_END' } }));
  });
  const final = vi.fn();
  const heard = vi.fn();
  const quiet = vi.fn();
  const stream = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`)(final, vi.fn(), heard, quiet);
  const loud = new Int16Array(480).fill(3000);
  const hush = new Int16Array(480);
  try {
    await vi.waitFor(() => expect(sockets).toBe(1));
    stream.push(loud);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    // 140 ms of quiet is not yet quiet; the 150th ms is.
    for (let i = 0; i < 7; i++) stream.push(hush);
    expect(quiet).not.toHaveBeenCalled();
    stream.push(hush);
    expect(quiet.mock.calls).toEqual([['Hi Ada']]);
    // The same words are told once; a frame that says it is a voice is a voice whatever its level.
    stream.push(hush);
    stream.push(hush, { voiced: true });
    for (let i = 0; i < 8; i++) stream.push(hush);
    expect(quiet).toHaveBeenCalledTimes(1);
    // Words that arrive after the voice stopped are told at once.
    late();
    await vi.waitFor(() => expect(quiet).toHaveBeenCalledTimes(2));
    expect(quiet.mock.calls[1]).toEqual(['Hi Ada here']);
    expect(final).not.toHaveBeenCalled();
    end();
    await vi.waitFor(() => expect(final.mock.calls).toEqual([['Hi Ada here']]));
    expect(quiet).toHaveBeenCalledTimes(2);
  } finally {
    stream.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it.each(['Call 555', 'I wondered if'])('Google listening releases %s after a bounded pause', async (fragment) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  server.on('connection', (socket) => {
    socket.once('message', () => {
      socket.send(JSON.stringify({ setupComplete: {} }));
      socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: fragment } } }));
      socket.send(JSON.stringify({ voiceActivity: { type: 'ACTIVITY_END' } }));
    });
  });
  const final = vi.fn();
  const quiet = vi.fn();
  const stream = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`)(
    final,
    vi.fn(),
    undefined,
    quiet,
  );
  const bare = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`)(vi.fn(), vi.fn());
  try {
    await vi.waitFor(() => expect(quiet.mock.calls).toEqual([[fragment]]), { timeout: 4000 });
    expect(final).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(final.mock.calls).toEqual([[fragment]]), { timeout: 4000 });
    for (let i = 0; i < 10; i++) bare.push(new Int16Array(480));
  } finally {
    stream.close();
    bare.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

/** A Google that writes down one line, with what the test sends in between. */
async function heardBy(
  run: (
    say: (text: string) => void,
    voice: (type: string) => void,
    push: (ms: number, loud: boolean) => void,
    final: ReturnType<typeof vi.fn>,
  ) => Promise<void>,
) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  const send = (value: unknown) => {
    for (const socket of server.clients) socket.send(JSON.stringify(value));
  };
  server.on('connection', (socket) => socket.once('message', () => socket.send(JSON.stringify({ setupComplete: {} }))));
  const final = vi.fn();
  const stream = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${address.port}`)(final, vi.fn());
  try {
    await vi.waitFor(() => expect(server.clients.size).toBe(1));
    await run(
      (text) => send({ serverContent: { inputTranscription: { text } } }),
      (type) => send({ voiceActivity: { type } }),
      (ms, loud) => {
        for (let at = 0; at < ms; at += 20) stream.push(new Int16Array(480).fill(loud ? 3000 : 0));
      },
      final,
    );
  } finally {
    stream.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

it('ends a turn at once when the pause is already over, and holds it while a voice goes on (PANT-3627)', async () => {
  await heardBy(async (say, voice, push, final) => {
    push(100, true);
    push(400, false);
    say('Are you open today?');
    voice('ACTIVITY_END');
    await vi.waitFor(() => expect(final.mock.calls).toEqual([['Are you open today?']]), { timeout: 200 });
    // Google closed a piece after a short pause, and the voice was back before the turn was over.
    push(100, true);
    say('My brakes squeal.');
    voice('ACTIVITY_END');
    voice('ACTIVITY_START');
    await new Promise((done) => setTimeout(done, 450));
    expect(final).toHaveBeenCalledTimes(1);
    push(400, false);
    say('Can you fix them?');
    voice('ACTIVITY_END');
    await vi.waitFor(() => expect(final).toHaveBeenCalledTimes(2), { timeout: 200 });
    expect(final.mock.calls[1]).toEqual(['My brakes squeal. Can you fix them?']);
  });
});

it('waits for the rest of a short number, and not after a whole one (PANT-3627)', async () => {
  await heardBy(async (say, voice, push, final) => {
    push(100, true);
    push(400, false);
    say('Call 202-555');
    voice('ACTIVITY_END');
    await new Promise((done) => setTimeout(done, 300));
    expect(final).not.toHaveBeenCalled();
    voice('ACTIVITY_START');
    say('-0143.');
    voice('ACTIVITY_END');
    await vi.waitFor(() => expect(final.mock.calls).toEqual([['Call 202-555-0143.']]), { timeout: 200 });
  });
});

it('Google listening notices a line that died without a word, and leaves one that answers alone (PANT-4160)', async () => {
  for (const autoPong of [true, false]) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong });
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    server.on('connection', (socket) => {
      socket.once('message', () => socket.send(JSON.stringify({ setupComplete: {} })));
    });
    const failed = vi.fn();
    const ears = googleListening(Secret.of('test-key'), `ws://127.0.0.1:${port}`, 400, [], 8000, 60)(vi.fn(), failed);
    if (autoPong) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(failed).not.toHaveBeenCalled();
    } else await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith('timeout'), { timeout: 4000 });
    ears.close();
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
