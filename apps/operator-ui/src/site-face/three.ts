// The website's 3D face (PANT-3713), loaded only when a visitor asks for it: Doorway's head built in code,
// drawn by the operator UI's own 3D face code. This file and everything it imports (three.js) are one chunk
// the page does not fetch until then.
import { type FaceScene, openFaceScene } from '../live/face-scene';
import { doorwayModel } from './doorway-model';

export type { FaceScene };

/** Opens Doorway on `canvas`; `dark` draws the arch in the logo's on-dark colour. */
export function openDoorway(canvas: HTMLCanvasElement, dark: boolean): Promise<FaceScene> {
  return openFaceScene(canvas, doorwayModel(dark));
}
