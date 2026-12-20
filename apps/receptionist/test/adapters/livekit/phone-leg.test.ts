import { expect, it } from 'vitest';
import { linearToMulaw, mulawToLinear } from '../../../src/adapters/voice-runtime/phone-audio.js';
import { settle } from '../../support/fake-relay.js';
import { FakeVoiceWorker } from '../../support/fake-voice-link.js';
import { call } from './phone-fixture.js';

it('keeps early caller frames in order at 16 kHz and plays only agent audio back at 8 kHz', async () => {
  const c = call();
  const send = (byte: number) =>
    c.relay.raw(
      JSON.stringify({
        event: 'media',
        streamId: 'stream',
        media: { track: 'inbound', payload: Buffer.alloc(160, byte).toString('base64') },
      }),
    );
  send(10);
  send(20);
  c.publish();
  await settle();
  expect(c.frames).toEqual([]);
  const stranger = new FakeVoiceWorker();
  c.hub.accept('phone-other-call-1', stranger.link);
  expect(stranger.isOpen()).toBe(false);
  c.hub.accept('phone-desk-call-1', c.worker.link);
  await c.attaching;
  send(30);
  await settle(5);
  expect(c.frames).toEqual([10, 20, 30].map((byte) => new Int16Array(320).fill(mulawToLinear(byte))));
  const pcm = new Int16Array(160).fill(-1500);
  c.agent(pcm);
  expect(c.relay.sent).toEqual([
    {
      event: 'playAudio',
      media: {
        sampleRate: 8000,
        contentType: 'audio/x-mulaw',
        payload: Buffer.alloc(160, linearToMulaw(-1500)).toString('base64'),
      },
    },
  ]);
  const done = c.runtime.session('call-1')?.done;
  c.worker.say('Transfer me');
  await expect(done).resolves.toMatchObject({ handoff: { kind: 'forward' } });
  expect(c.worker.spoken()).toEqual(['Welcome.', 'Putting you through.']);
  expect(c.relay.closeCode).toBe(1000);
  c.agent(pcm);
  expect(c.relay.sent).toHaveLength(1);
});

it('cancels a pending publication even if the worker has already joined', async () => {
  const c = call();
  c.hub.accept('phone-desk-call-1', c.worker.link);
  c.relay.socket.close(1000);
  await expect(c.attaching).rejects.toThrow('connection ended');
  expect(c.worker.isOpen()).toBe(false);
  expect(c.hub.waiting.size).toBe(0);
  c.publish();
  await c.runtime.dispose();
});
