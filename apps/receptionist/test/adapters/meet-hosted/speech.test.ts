// J3.106: the receptionist speaks with its own voice, once, and stops when somebody speaks.
import { describe, expect, it } from 'vitest';
import { CLIP_MAX_CHARS, clips, mp3Millis, SILENT_MP3 } from '../../../src/adapters/channel/meet-hosted/sound.js';
import { settle } from '../../meetings/rig.js';
import { fakeVoice, hostedRig, mp3, TARGET } from './rig.js';

describe('speaking in the meeting (J3.106)', () => {
  it("speaks through the receptionist's own voice", async () => {
    const rig = hostedRig();
    const { media } = await rig.inside();
    let over = false;
    const speaking = media.speak('Thanks, I have noted that.').then(() => {
      over = true;
    });
    await settle(10);
    expect(rig.asked.map(({ text, format }) => [text, format])).toEqual([['Thanks, I have noted that.', 'mp3']]);
    const clip = { kind: 'mp3', b64_data: Buffer.from(mp3(50)).toString('base64') };
    expect(rig.service.to('POST', '/output_audio/').map(({ body }) => body)).toEqual([clip]);
    // It counts as said once the clip has had the time to play: fifty frames of 24 ms.
    await rig.pass(1_000);
    expect(over).toBe(false);
    await rig.pass(500);
    await speaking;
    expect(rig.service.to('POST', '/output_audio/')).toHaveLength(1);
    expect(rig.service.to('DELETE', '/output_audio/')).toHaveLength(0);

    for (const voice of [undefined, fakeVoice(1, ['wav']).voice]) {
      const mute = hostedRig({ voice });
      expect(mute.joiner.canJoin(TARGET)).toBe(false);
      expect((await mute.join()).state).toBe('failed');
      expect(mute.service.requests).toEqual([]);
    }
  });

  it('an interruption ends the clip, and the next line is said after that', async () => {
    const rig = hostedRig();
    const { media } = await rig.inside();
    const first = media.speak('A line that somebody talks over.');
    await settle(10);
    media.interrupt();
    await first;
    await media.speak('').catch(() => {});
    const second = media.speak('The next line.');
    await rig.pass(2_000);
    await second;
    const audio = rig.service.requests.filter(({ path }) => path.endsWith('/output_audio/'));
    expect(audio.map(({ method }) => method)).toEqual(['POST', 'DELETE', 'POST']);
  });

  it('a long reply goes out in pieces, one after another', async () => {
    const rig = hostedRig();
    const { media } = await rig.inside();
    const text = 'This is one sentence of a long reply. '.repeat(40).trim();
    const speaking = media.speak(text);
    await settle(10);
    expect(rig.service.to('POST', '/output_audio/')).toHaveLength(1);
    await rig.pass(10_000);
    await speaking;
    expect(rig.asked.length).toBe(Math.ceil(text.length / CLIP_MAX_CHARS));
    expect(rig.asked.map((request) => request.text).join(' ')).toBe(text);
    expect(rig.asked.every((request) => request.text.endsWith('.'))).toBe(true);
  });

  it('a line that cannot be said fails without the reason of the voice or the service', async () => {
    const rig = hostedRig();
    const { media } = await rig.inside();
    rig.service.up = false;
    await expect(media.speak('Hello.')).rejects.toThrow('the meeting bot could not say a line');
  });

  it('counts how long a file plays', () => {
    expect(mp3Millis(mp3(50))).toBeCloseTo(1_200);
    expect(mp3Millis(Buffer.from(SILENT_MP3, 'base64'))).toBeCloseTo(240);
    // MPEG-1 at 128 kbit/s and 44.1 kHz behind a tag: 417 bytes and 26.12 ms a frame.
    const frame = Buffer.alloc(417);
    frame.set([0xff, 0xfb, 0x90, 0x64]);
    const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 0xff, 0xfb, 0x90, 0x64, 0]);
    expect(mp3Millis(Buffer.concat([tag, frame, frame]))).toBeCloseTo(52.24, 1);
    expect(mp3Millis(Buffer.from('no sound at all'))).toBe(0);
  });

  it('cuts after a sentence, else between words, else where it must', () => {
    expect(clips('One two. Three four.', 12)).toEqual(['One two.', 'Three four.']);
    expect(clips('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(clips('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(clips('  ', 4)).toEqual([]);
  });
});
