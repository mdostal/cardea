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
        else socket.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'Hi Ada' } } }));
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
        },
      });
      const audio = JSON.parse(frames[1] ?? '').realtimeInput.audio;
      expect(audio.mimeType).toBe('audio/pcm;rate=16000');
      expect(Buffer.from(audio.data, 'base64')).toHaveLength(682);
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
