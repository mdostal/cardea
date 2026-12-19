// The Plivo media stream for a speech-to-speech runtime (PANT-2921). Carrier speech gets the stream
// through the Deepgram bridge (media.ts); a runtime that takes raw media (Gemini Live) gets the stream
// itself. Frames that arrive before the runtime listens are kept, in order, and handed over then.
import type { PublicSocket } from '../../../contracts/public-routes.js';
import type { MediaSocket } from '../../voice-runtime/gemini-live/session.js';

/** The most frames kept before the runtime listens: about two seconds of 20 ms audio. */
const EARLY_FRAMES = 100;

/** The stream as a `MediaSocket` that keeps early frames until `onMessage`. */
export function heldMedia(socket: PublicSocket): MediaSocket {
  const early: string[] = [];
  let deliver: ((text: string) => void) | undefined;
  socket.onMessage((text) => {
    if (deliver) deliver(text);
    else if (early.length < EARLY_FRAMES) early.push(text);
  });
  return {
    onMessage(cb) {
      deliver = cb;
      for (const text of early.splice(0)) cb(text);
    },
    onClose: (cb) => socket.onClose(cb),
    send: (text) => socket.send(text),
    close: (code) => socket.close(code),
    isOpen: () => socket.isOpen(),
  };
}
