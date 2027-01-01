// What a caller hears first on a recorded call, for the settings page and agents (PANT-4294): the stored greeting of
// the receptionist put through the same code that answers a call. Nothing is stored and no model is called.
import { roleAudienceOf } from '../assistants/audience.js';
import { possibleGreetings } from '../assistants/greetings.js';
import { assistantForCall, readGreetingList } from '../assistants/store.js';
import { wearAssistant } from '../assistants/wear.js';
import {
  announceRecording,
  LONG_WORDING,
  longIsAdded,
  type RecordingWording,
  spokenOpening,
  standaloneAnnouncement,
  wordingKind,
} from '../recording/wording.js';
import { renderGreeting, ScreeningConfigError } from '../screening/config.js';
import { type ScreeningSettingsDocument, settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';

/** How many of a list of greetings are shown. */
const EXAMPLES = 4;

export interface RecordingWords {
  wording: 'short' | 'long' | 'own';
  /** The words, one for each greeting it may say, at most four. */
  first_words: string[];
  /** How many different greetings there are. */
  greetings: number;
  /** Said when recording starts later in a call. */
  later: string;
  /** True when the long sentence is said as well, because code cannot tell that the own one says it plainly. */
  long_added: boolean;
}

export async function readRecordingWords(
  home: HomePath,
  slug: Slug,
  tried?: RecordingWording,
): Promise<RecordingWords> {
  const { document } = await readReceptionistFile(home, slug, readSettings);
  const wording = tried ?? document.recording.wording ?? LONG_WORDING;
  const source = settingsConfigSource({ readSettings: async () => document as unknown as ScreeningSettingsDocument });
  let setup: Awaited<ReturnType<typeof source.load>>;
  try {
    setup = await source.load();
  } catch (error) {
    if (!(error instanceof ScreeningConfigError)) throw error;
    // Not set up far enough to have a greeting: the words alone.
    const only = standaloneAnnouncement(wording);
    return {
      wording: wordingKind(wording),
      first_words: [only],
      greetings: 0,
      later: only,
      long_added: longIsAdded(wording),
    };
  }
  const paired = await assistantForCall(home, slug);
  // A role with several assistants greets in its own name until it is known who calls.
  const worn =
    paired === undefined || paired.pairing.mix !== undefined ? setup : wearAssistant(setup, paired.assistant);
  const { receptionistName, assistantName } = worn;
  const names = [receptionistName, assistantName];
  const list = await readGreetingList(home, paired?.assistant.slug ?? slug);
  const own =
    list === undefined
      ? []
      : possibleGreetings(list, {
          audience: paired?.pairing.audience ?? (await roleAudienceOf(home, slug)),
          receptionistName,
          assistantName,
        });
  const voice = document.adapters.voice_runtime?.settings as { greetingMode?: unknown } | undefined;
  const greetings: (string | undefined)[] =
    voice?.greetingMode === 'silent'
      ? [undefined]
      : own.length > 0
        ? own.map(({ line }) => line)
        : [renderGreeting(worn.greeting, receptionistName, assistantName)];
  // Spread over the list, so the examples differ in more than their last words.
  const step = Math.max(1, Math.floor(greetings.length / EXAMPLES));
  const shown = greetings.filter((_, i) => i % step === 0).slice(0, EXAMPLES);
  return {
    wording: wordingKind(wording),
    first_words: shown.map((greeting) => spokenOpening(announceRecording(wording, greeting, names))),
    greetings: greetings.length,
    later: standaloneAnnouncement(wording, names),
    long_added: longIsAdded(wording, names),
  };
}
