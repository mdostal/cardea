import { expect, it } from 'vitest';
import { roomSoundClipsDescriptor } from '../../../src/adapters/room-sound/clips.js';

it('reports LiveKit Plivo playback separately from unsupported LiveKit meetings', async () => {
  const notes = await roomSoundClipsDescriptor.doctor?.({} as never);
  const messages = notes?.map((note) => note.message);
  expect(messages).toContainEqual(expect.stringMatching(/^Room sound plays on: .*Plivo[^;]*LiveKit/));
  expect(messages).toContainEqual(expect.stringMatching(/^Room sound cannot play on: .*LiveKit meetings/));
});
