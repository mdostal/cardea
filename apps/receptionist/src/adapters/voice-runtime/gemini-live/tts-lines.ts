// The fixed lines of a Live call in the receptionist's TTS voice (PANT-2921, grill L5): the opening
// line, refusals, function lines and an operator's lines are said word for word by the TTS adapter in
// the voice of the same name as the Live voice, then played on the phone as 8 kHz mu-law.
import type { TtsAdapter } from '@cardea/conversation';
import { pcmToMulaw8k, wavPcm } from '../phone-audio.js';

/** How long one line may take to be spoken, retries included. */
export const LINE_SPEECH_TIMEOUT_MS = 10_000;

/** Speaks a line with a WAV-giving TTS adapter, as phone audio. */
export function ttsLineSpeaker(tts: TtsAdapter): (text: string, signal: AbortSignal) => Promise<Buffer> {
  return async (text, signal) => {
    const spoken = await tts.speak({
      text: text.length > tts.maxChars ? text.slice(0, tts.maxChars) : text,
      format: 'wav',
      timeoutMs: LINE_SPEECH_TIMEOUT_MS,
      signal,
    });
    const pcm = wavPcm(spoken.audio);
    if (pcm === undefined) throw new Error('the TTS voice gave audio that is not 16-bit PCM WAV');
    return pcmToMulaw8k(pcm.pcm, pcm.rate);
  };
}
