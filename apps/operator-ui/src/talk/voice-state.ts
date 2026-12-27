// What the install says about voice for one receptionist (PANT-3420, PANT-3517): whether it is ready,
// who hears what is said, and what is missing. Talk by voice and dictation into a text box read the
// same answer, from `talk.voice`, because they use the same speech-to-text.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TriedAssistant, VoiceMissing } from '../api/operations';
import { useServices } from '../app/services';

/** Who hears the voice, said before the microphone is asked for (PANT-3420). */
export const VOICE_HEARD_BY = {
  google: 'By voice, what you say goes to Google to be written down.',
  openai: 'By voice, what you say goes to OpenAI to be written down.',
  own_server: 'By voice, what you say goes to your own speech server to be written down.',
} as const;
export const PLAIN_HTTP_NOTE =
  'Talking by voice needs the microphone, and browsers only give it to a page on https or on the computer that runs Cardea. This page is on plain http from another device, so open Cardea at its https address, or on that computer.';

/** What is missing for voice, in one line; the page puts the way to fix it beside it. */
export const VOICE_MISSING_LINE: Record<VoiceMissing, string> = {
  voice_runtime: 'Voice is not set up for this receptionist. Choose its voice in Settings.',
  receptionist: 'This receptionist is not ready yet. Finish its setup in Settings first.',
  speech_key: 'Voice needs its speech key. Paste it below.',
  speech_server:
    'Your speech server cannot be reached, so the voice is off. Start it, or choose another speech provider in Settings. Cardea does not send the audio anywhere else.',
  this_voice:
    'This voice cannot be used in a talk here yet: its key is missing, or it needs a Google key to listen. You can still play it above and talk by typing.',
  not_running: 'Voice is set up but not running yet. One restart of Cardea starts it; that takes a few seconds.',
};

export type VoiceState =
  | { kind: 'unknown' }
  | { kind: 'ready'; heardBy?: keyof typeof VOICE_HEARD_BY }
  | { kind: 'missing'; missing?: VoiceMissing }
  | { kind: 'unchecked' };

/** `trying` asks about an assistant that is not saved: the Customize page's voice (PANT-3532). */
export function useVoiceState(slug: string | null, trying?: TriedAssistant): [VoiceState, () => void] {
  const { client } = useServices();
  const { voice_provider, voice_model, voice } = trying ?? {};
  const [state, setState] = useState<VoiceState>({ kind: 'unknown' });
  // Only the latest question's answer counts.
  const latest = useRef(0);
  const ask = useCallback(() => {
    const asked = ++latest.current;
    setState({ kind: 'unknown' });
    if (!slug) return;
    client
      .call('talk.voice', {
        slug,
        ...(voice_provider ? { voice_provider } : {}),
        ...(voice_model ? { voice_model } : {}),
        ...(voice ? { voice } : {}),
      })
      .then(
        (result) => {
          if (asked !== latest.current || result.kind !== 'done') return;
          const { configured, missing, heard_by: heardBy } = result.data;
          setState(
            configured
              ? { kind: 'ready', ...(heardBy ? { heardBy } : {}) }
              : { kind: 'missing', ...(missing ? { missing } : {}) },
          );
        },
        () => {
          // Not reachable or not allowed: the Talk page's button says so, it is never just gone.
          if (asked === latest.current) setState({ kind: 'unchecked' });
        },
      );
  }, [client, slug, voice_provider, voice_model, voice]);
  useEffect(() => {
    ask();
    return () => {
      latest.current++;
    };
  }, [ask]);
  return [state, ask];
}
