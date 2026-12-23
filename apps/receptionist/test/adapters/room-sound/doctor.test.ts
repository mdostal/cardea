import { expect, it } from 'vitest';
import { roomSoundClipsDescriptor } from '../../../src/adapters/room-sound/clips.js';

it('reports LiveKit on Plivo and in Google Meet as playing, and the talk page as silent', async () => {
  const notes = await roomSoundClipsDescriptor.doctor?.({} as never);
  const messages = notes?.map((note) => note.message);
  expect(messages).toContainEqual(expect.stringMatching(/^Room sound plays on: .*Plivo[^;]*LiveKit/));
  expect(messages).toContainEqual(
    expect.stringMatching(/^Room sound plays on: .*Google Meet with speech voice_runtime through LiveKit/),
  );
  expect(messages).toContainEqual(expect.stringMatching(/^Room sound cannot play on: .*the local talk page/));
  expect(messages).not.toContainEqual(expect.stringMatching(/^Room sound cannot play on: .*LiveKit/));
});
