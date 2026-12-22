import { once } from 'node:events';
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
    ears.start(googleListening(Secret.of('test-key'), ['Ada', 'Example'], `ws://127.0.0.1:${address.port}`));
    ears.frame({ id: 1, name: 'Guest', at: 1000, audio: Buffer.alloc(1024, 8).toString('base64') });
    ears.captions([{ speaker: 'Guest', text: 'Hi Aida' }]);
    expect(deliver).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1), { timeout: 4000 });
    if (action === 'final') {
      expect(frames.join('')).not.toContain('test-key');
      expect(JSON.parse(frames[0] ?? '')).toMatchObject({
        setup: {
          model: 'models/gemini-3.5-transcribe-live',
          inputAudioTranscription: { customVocabulary: ['Ada', 'Example'] },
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

it('Google listening keeps a number read out in two parts together', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (typeof address === 'string' || !address) throw new Error('Missing test address');
  const said = (text: string) => JSON.stringify({ serverContent: { inputTranscription: { text } } });
  const voice = (type: string) => JSON.stringify({ voiceActivity: { type } });
  server.on('connection', (socket) => {
    socket.once('message', () => {
      socket.send(JSON.stringify({ setupComplete: {} }));
      for (const line of [said('My number is 555'), voice('ACTIVITY_END'), voice('ACTIVITY_START')]) socket.send(line);
      setTimeout(() => {
        for (const line of [said(' 0100.'), voice('ACTIVITY_END')]) socket.send(line);
      }, 1500);
    });
  });
  const final = vi.fn();
  const failed = vi.fn();
  const stream = googleListening(Secret.of('test-key'), [], `ws://127.0.0.1:${address.port}`)(final, failed);
  try {
    await vi.waitFor(() => expect(final).toHaveBeenCalled(), { timeout: 10_000 });
    expect(final.mock.calls).toEqual([['My number is 555 0100.']]);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    stream.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
