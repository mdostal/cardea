// The picture a meeting sees of whoever answers for a receptionist (PANT-3338, PANT-3429, PANT-4774).
import { defaultMeetCamera, loadMeetCamera, type MeetCameraConfig, meetCameraFace } from '../adapters/index.js';
import { pairedPresence } from '../assistants/presence.js';
import { readFace } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';

/**
 * A role paired with an assistant shows the character the assistant wears; the face (picture, 2D or 3D) is as the
 * assistant's is set, and the meeting is never held up for it. An assistant without a character, or with one that
 * cannot be read, shows the default picture: the camera's label is its own name, so nobody is an empty tile.
 */
export async function meetCameraOf(
  home: HomePath,
  slug: string,
  mode: Parameters<typeof meetCameraFace>[0],
  onStills?: (reason: string, instead: 'picture face' | 'pictures') => void,
): Promise<MeetCameraConfig | undefined> {
  try {
    const paired = await pairedPresence(home, slug);
    const wearer = paired === undefined ? slug : paired.characterId;
    if (wearer !== null) {
      const face = meetCameraFace(mode, await readFace(home, paired?.assistant ?? slug));
      const own = loadMeetCamera(home, wearer, face, onStills);
      if (own !== undefined) return own;
    }
  } catch {
    // Whatever cannot be read, the default picture stands in for it.
  }
  return defaultMeetCamera();
}
