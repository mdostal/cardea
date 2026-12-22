import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { linearToMulaw, mulawToLinear } from '../../../src/adapters/voice-runtime/phone-audio.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { openRoomSound } from '../../../src/room-sound/clips.js';
import { ROOM_SOUND_DEFAULTS } from '../../../src/room-sound/kinds.js';
import { rmsDbfs } from '../../../src/room-sound/pcm.js';
import { settle } from '../../support/fake-relay.js';
import { call } from './phone-fixture.js';

async function connected(choice: 'office' | 'none') {
  const home = mkdtempSync(join(tmpdir(), 'phone-bed-')) as HomePath;
  const open = () => openRoomSound(home, { ...ROOM_SOUND_DEFAULTS, choice, level_dbfs: -30 }, 8000, () => 0)?.mixer;
  const mixer = open();
  const reference = open();
  rmSync(home, { recursive: true, force: true });
  const c = call(mixer);
  c.publish();
  c.hub.accept('phone-desk-call-1', c.worker.link);
  await c.attaching;
  function audio() {
    return Buffer.concat(
      c.relay.sent.map((frame) =>
        Buffer.from((frame as unknown as { media: { payload: string } }).media.payload, 'base64'),
      ),
    );
  }
  return { ...c, mixer, reference, audio };
}

const encode = (pcm: Int16Array) => Buffer.from(pcm.map(linearToMulaw));
const peaks = Int16Array.from({ length: 160 }, (_, i) => (i % 2 ? -32768 : 32767));

it('preserves both full-scale peaks and plays office at -30 dBFS in silence', async () => {
  const c = await connected('office');
  c.agent(peaks);
  expect(c.audio()).toEqual(encode(peaks));
  const quiet = new Int16Array(160);
  for (let i = 0; i < 275; i++) c.agent(quiet);
  const bed = Int16Array.from(c.audio().subarray(160), mulawToLinear);
  expect(bed.length).toBe(44000);
  expect(rmsDbfs(bed)).toBeCloseTo(-30, 0);
  c.relay.socket.close(1000);
  expect(c.mixer?.stopped).toBe(true);
  c.agent(peaks);
  expect(c.relay.sent).toHaveLength(276);
});

it('mixes the bed under quieter speech without changing the caller track', async () => {
  const c = await connected('office');
  const speech = new Int16Array(160).fill(2000);
  c.agent(speech);
  if (!c.reference) throw new Error('Missing office clip');
  expect(c.audio()).toEqual(encode(c.reference.mix(speech)));
  expect(c.audio()).not.toEqual(encode(speech));
  expect(c.frames).toEqual([]);
  c.relay.socket.close(1000);
});

it('passes speech and silence byte for byte with none', async () => {
  const c = await connected('none');
  const speech = Int16Array.from(peaks, (_, i) => i * 400 - 32000);
  c.agent(speech);
  c.agent(new Int16Array(160));
  c.relay.socket.close(1000);
  expect(c.audio()).toEqual(Buffer.concat([encode(speech), Buffer.alloc(160, 255)]));
});

it.each(['forward', 'hang-up'])('drains only the fade on %s and ignores later frames', async (end) => {
  const c = await connected('office');
  const done = c.runtime.session('call-1')?.done;
  c.agent(new Int16Array(160));
  if (end === 'forward') c.worker.say('Transfer me');
  else c.relay.raw(JSON.stringify({ event: 'stop', streamId: 'stream' }));
  await settle();
  await done;
  expect(c.relay.closeCode).toBe(1000);
  expect(c.mixer?.stopped).toBe(true);
  c.agent(peaks);
  const ref = c.reference;
  if (!ref) throw new Error('Missing office clip');
  const first = ref.bed(160);
  ref.stop();
  expect(c.audio()).toEqual(Buffer.concat([encode(first), encode(ref.bed(320))]));
});
