// `room_sound.clips` (D79): the room sound adapter of this build. It plays a looping clip, one of
// those shipped with Cardea or one the operator added to the install, under the receptionist's
// voice. No secret and no service: the clips are files on this machine.
//
// A voice path can carry room sound only where Cardea makes or handles the outgoing audio itself.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { ROOM_SOUND_CAPABILITY, type RoomSoundAdapter, type RoomSoundRequest } from '../../contracts/room-sound.js';
import { openRoomSound } from '../../room-sound/clips.js';

export const ROOM_SOUND_CLIPS_ID = 'room_sound.clips';

/** Where room sound plays and where it cannot, as doctor and the docs say it. */
export const ROOM_SOUND_PATHS = Object.freeze({
  plays: [
    'Plivo phone calls with carrier speech or LiveKit (Cardea sends the call audio)',
    'Google Meet through the browser bot (Cardea makes the meeting audio track)',
    'Google Meet with speech voice_runtime through LiveKit (the Meet tab plays the agent voice over the loop)',
  ],
  silent: [
    'Twilio phone calls with carrier speech (the carrier makes the voice from text; Cardea sends no audio)',
    'the hosted meeting bot and joinly (the service makes the audio)',
    'the local talk page',
  ],
});

/** The adapter itself: a bed from the install's clips. */
export const roomSoundClips: RoomSoundAdapter = Object.freeze({
  open: ({ home, settings, sampleRate, random }: RoomSoundRequest) => {
    try {
      return openRoomSound(home, settings, sampleRate, random);
    } catch {
      return undefined;
    }
  },
});

export const roomSoundClipsDescriptor: AdapterDescriptor<typeof ROOM_SOUND_CAPABILITY> = {
  descriptorVersion: 1,
  id: ROOM_SOUND_CLIPS_ID,
  capability: ROOM_SOUND_CAPABILITY,
  title: 'Room sound from clips',
  summary:
    'Optional and off by default: a quiet looping background (a fan, a home, an office, a coffee shop, or your own) under the voice on calls and in meetings.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'room-sound-clips',
      title: 'Room sound',
      help: 'Nothing to set up here. Hear and choose the sound on the Customize page or with cardea room_sound set, and add your own there or with cardea room_sound add.',
      fields: [],
    },
  ],
  async doctor() {
    return [
      { level: 'ok', message: `Room sound plays on: ${ROOM_SOUND_PATHS.plays.join('; ')}.` },
      { level: 'ok', message: `Room sound cannot play on: ${ROOM_SOUND_PATHS.silent.join('; ')}.` },
    ];
  },
  async create(): Promise<RoomSoundAdapter> {
    return roomSoundClips;
  },
};
