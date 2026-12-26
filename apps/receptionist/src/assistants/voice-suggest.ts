// A voice for each assistant setup makes (PANT-3518): suggested from its manner, and never the voice of another
// assistant on the install, so the assistants sound different. The suggestion goes into the same assistants.set
// approval as the manner (D41); a person can change it there or later. Voices are matched on their speaking style
// only, never on a name: a name says nothing about how somebody should sound.
import { GOOGLE_SPEECH_VOICE_STYLES, GOOGLE_SPEECH_VOICES } from '../adapters/tts/google.js';
import { SPEECH_VOICES } from '../adapters/tts/openai.js';

export type VoiceProvider = 'google' | 'openai';

export interface SuggestedVoice {
  provider: VoiceProvider;
  voice: string;
}

/** Words of a manner and the Google speaking styles that suit them, best first. */
const STYLES_BY_WORD: readonly (readonly [RegExp, readonly string[]])[] = [
  [/warm|friendly|kind|welcom|cheer/i, ['Warm', 'Friendly', 'Gentle']],
  [/calm|gentle|soft|patient|sooth|quiet/i, ['Gentle', 'Soft', 'Even', 'Smooth']],
  [/upbeat|lively|energ|bubbl|enthusias|playful|fun/i, ['Upbeat', 'Lively', 'Bright', 'Excitable']],
  [/formal|firm|professional|direct|brisk|efficient|serious/i, ['Firm', 'Clear', 'Even', 'Informative']],
  [/casual|relaxed|laid|easy|informal/i, ['Casual', 'Easy-going', 'Breezy']],
  [/expert|knowledg|technical|precise|thorough/i, ['Knowledgeable', 'Informative', 'Clear']],
  [/mature|wise|senior|older|seasoned/i, ['Mature', 'Firm']],
];
const USUAL_STYLES: readonly string[] = ['Friendly', 'Clear', 'Warm', 'Bright', 'Smooth'];

/** The Google voices in the order they suit `manner`: those of matching styles first, then the rest as listed. */
function googleOrder(manner: string): string[] {
  const styles = [
    ...STYLES_BY_WORD.filter(([words]) => words.test(manner)).flatMap(([, wanted]) => wanted),
    ...USUAL_STYLES,
  ];
  const ranked = styles.flatMap((style) => GOOGLE_SPEECH_VOICES.filter((v) => GOOGLE_SPEECH_VOICE_STYLES[v] === style));
  return [...new Set([...ranked, ...GOOGLE_SPEECH_VOICES])];
}

/** The speech provider whose voices fit an install whose model is `llmAdapter`: Google with Google, else OpenAI. */
export function voiceProviderFor(llmAdapter: string): VoiceProvider {
  return llmAdapter === 'llm.google' ? 'google' : 'openai';
}

/**
 * One voice per assistant, in the order given: the first that suits its manner and nobody has yet. `taken` holds
 * voices already worn on the install. When every voice is taken, the best suited one is used again.
 */
export function suggestVoices(
  provider: VoiceProvider,
  assistants: readonly { manner?: string | undefined }[],
  taken: Iterable<string> = [],
): SuggestedVoice[] {
  const used = new Set([...taken].map((voice) => voice.toLowerCase()));
  return assistants.map(({ manner }) => {
    const order = provider === 'google' ? googleOrder(manner ?? '') : [...SPEECH_VOICES];
    const voice = order.find((one) => !used.has(one.toLowerCase())) ?? (order[0] as string);
    used.add(voice.toLowerCase());
    return { provider, voice };
  });
}
