// Where a voice conversation of the Talk page is held, so that the voice chosen for the assistant is the voice
// heard (PANT-3532): the receptionist's local voice pair when its speech provider has that voice, else the path
// on its Google key, which speaks with any speech adapter that gives WAV. A pair on a speech server of your own
// is never left for a cloud service because of a stored voice, and a voice being tried is never swapped for
// another one: undefined says it cannot be spoken here.
import type { CharacterVoice } from '../character/format.js';
import type { Slug } from '../store/slug.js';
import { pairVoiceOf, type storedPairSpeech } from './stored-voice.js';

export type TalkVoiceRoute = 'pair' | 'google';

export interface TalkRouteDeps {
  /** Whether the receptionist's local pair runs. */
  pairRuns(slug: Slug): boolean;
  /** What that pair speaks with; undefined when its settings cannot be read. */
  pairSpeech(slug: Slug): ReturnType<typeof storedPairSpeech>;
  google?: { ready(slug: Slug): Promise<boolean>; speaks(slug: Slug, voice: CharacterVoice): Promise<boolean> };
  /** The voice of the assistant that answers for the receptionist by default. */
  storedVoice(slug: Slug): Promise<CharacterVoice | undefined>;
}

export async function talkVoiceRoute(
  deps: TalkRouteDeps,
  slug: Slug,
  tried?: CharacterVoice,
): Promise<TalkVoiceRoute | undefined> {
  const named = (voice: CharacterVoice | undefined) =>
    voice?.voice === undefined && voice?.provider === undefined ? undefined : voice;
  const google = async (voice: CharacterVoice | undefined): Promise<boolean> =>
    deps.google !== undefined &&
    (await deps.google.ready(slug)) &&
    (voice === undefined || (await deps.google.speaks(slug, voice)));
  if (!deps.pairRuns(slug)) return (await google(named(tried))) ? 'google' : undefined;
  const voice = named(tried) ?? named(await deps.storedVoice(slug));
  if (voice === undefined) return 'pair';
  const pair = await deps.pairSpeech(slug);
  if (pair === undefined) return 'pair';
  const speaks = pairVoiceOf(voice, pair.provider) !== undefined;
  // The pair has no speaking style, so a voice with one is better on the other path.
  if (speaks && (voice.instructions === undefined || pair.ownServer)) return 'pair';
  if (!pair.ownServer && (await google(voice))) return 'google';
  return speaks || named(tried) === undefined ? 'pair' : undefined;
}
