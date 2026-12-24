// The conversation states the character's face knows (PANT-3421), on their own so a screen that lists them
// (the Characters preview's state buttons) does not pull the face's motion into the first page load.
export const FACE_STATES = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'pleased',
  'sorry',
  'confused',
  'goodbye',
] as const;
export type FaceState = (typeof FACE_STATES)[number];
