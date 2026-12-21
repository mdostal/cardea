// The Gemini Live voices this adapter accepts (PANT-2921). The list is the adapter's own: a Live
// voice name outside it is refused with a plain message naming the setting, so a typo never
// reaches Google as a silent default. The names are Google's 30 documented prebuilt voices, which
// the Google TTS adapter speaks too, so a scripted line can be said in the voice of the same name.
import { GOOGLE_SPEECH_VOICES } from '../../tts/google.js';

/** The default Live voice. */
export const DEFAULT_LIVE_VOICE = 'Puck';

export const GEMINI_LIVE_VOICES: readonly string[] = Object.freeze([...GOOGLE_SPEECH_VOICES]);

/** The list's own spelling of `name`, matched without regard to case; `undefined` when it is not on the list. */
export function liveVoiceName(name: string): string | undefined {
  const wanted = name.trim().toLowerCase();
  return GEMINI_LIVE_VOICES.find((voice) => voice.toLowerCase() === wanted);
}

/** The refusal for a voice name outside the list, naming the setting it was given in. */
export function liveVoiceRefusal(name: string, setting: string): string {
  const shown = name.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 64);
  return `${setting}: "${shown}" is not a Gemini Live voice. Choose one of ${GEMINI_LIVE_VOICES.join(', ')}.`;
}

/**
 * The Live voice for a receptionist: its own setting first (already checked), else its character's
 * Google voice, else `Puck`. A character's voice outside the list is refused, naming where it is set.
 */
export function chooseLiveVoice(
  setting: string | undefined,
  character?: { provider?: string; voice?: string },
): string {
  if (setting !== undefined) return setting;
  const provider = character?.provider?.trim().toLowerCase();
  const fromCharacter = character?.voice?.trim();
  if (fromCharacter === undefined || fromCharacter === '') return DEFAULT_LIVE_VOICE;
  if (provider !== undefined && provider !== 'google' && provider !== 'gemini' && provider !== 'tts.google') {
    return DEFAULT_LIVE_VOICE; // Another provider's voice is not a Live voice: the Live default speaks.
  }
  const known = liveVoiceName(fromCharacter);
  if (known === undefined) throw new Error(liveVoiceRefusal(fromCharacter, "the character's voice (voice.voice)"));
  return known;
}
