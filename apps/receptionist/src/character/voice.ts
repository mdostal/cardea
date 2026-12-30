// Character voice resolution, style-prompt delimiting and meeting-bot env file management (s9-character-voice, D67).
// When a character defines a voice, it overrides the TTS model, voice and speaking style instructions
// (capped and delimited like the persona). With no character voice, nothing changes from today.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ResolverChoice, Secret } from '@cardea/conversation';
import { TTS_CARTESIA_ID } from '../adapters/tts/cartesia.js';
import { TTS_DEEPGRAM_ID } from '../adapters/tts/deepgram.js';
import { TTS_ELEVENLABS_ID } from '../adapters/tts/elevenlabs.js';
import { GOOGLE_SPEECH_MODELS, TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import { TTS_OPENAI_ID } from '../adapters/tts/openai.js';
import { TTS_OPENAI_COMPATIBLE_ID } from '../adapters/tts/openai-compatible.js';
import { TTS_XAI_ID } from '../adapters/tts/xai.js';
import { assistantPresence, pairedPresence } from '../assistants/presence.js';
import type { HomePath } from '../home/resolve.js';
import { stripControl } from '../screening/config.js';
import { containedReceptionistDir, parseSlug } from '../store/slug.js';
import { CHARACTER_CAPS, type CharacterVoice } from './format.js';
import { type InstalledCharacter, readInstalledCharacter } from './store.js';

export const VOICE_STYLE_BEGIN = '--- BEGIN VOICE STYLE ---';
export const VOICE_STYLE_END = '--- END VOICE STYLE ---';

/** Holds a key value, so no backup and no pack may carry it (PANT-4235). */
export const ENV_FILE_NAME = 'meeting-bot.env';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Caps and delimits speaking style instructions like the persona block.
 * Returns `undefined` when `raw` is absent or empty after stripping control characters.
 */
export function formatVoiceInstructions(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = stripControl(raw).slice(0, CHARACTER_CAPS.voiceInstructions).trim();
  if (cleaned === '') return undefined;
  return `${VOICE_STYLE_BEGIN}\n${cleaned}\n${VOICE_STYLE_END}`;
}

/** True when `voice` sets at least one voice field. */
export function hasCharacterVoice(voice: CharacterVoice | undefined): voice is CharacterVoice {
  if (voice === undefined) return false;
  return (
    voice.provider !== undefined ||
    voice.model !== undefined ||
    voice.voice !== undefined ||
    voice.instructions !== undefined
  );
}

/** The voices an operator brings with a key or a server of their own (PANT-3533), by adapter id. */
const BRING_YOUR_OWN_VOICE: readonly string[] = [
  TTS_ELEVENLABS_ID,
  TTS_DEEPGRAM_ID,
  TTS_CARTESIA_ID,
  TTS_OPENAI_COMPATIBLE_ID,
];

/** Maps a character's `voice.provider` label to a Cardea TTS adapter id, if recognised. */
export function ttsAdapterIdForProvider(provider: string | undefined): string | undefined {
  if (provider === undefined) return undefined;
  const normalized = provider.trim().toLowerCase();
  if (normalized === 'google' || normalized === 'gemini' || normalized === TTS_GOOGLE_ID) return TTS_GOOGLE_ID;
  if (normalized === 'openai' || normalized === TTS_OPENAI_ID) return TTS_OPENAI_ID;
  if (normalized === 'xai') return TTS_XAI_ID;
  const own = BRING_YOUR_OWN_VOICE.find((id) => normalized === id.slice('tts.'.length));
  if (own !== undefined) return own;
  // Any other speech adapter is named by its own id (PANT-3532); the registry says whether this build has it.
  if (/^tts\.[a-z0-9][a-z0-9-]{0,40}$/.test(normalized)) return normalized;
  return undefined;
}

/**
 * Applies a character's voice to a receptionist's resolved `tts` adapter choice.
 * With no character voice, returns `choice` unchanged.
 */
export function applyCharacterVoiceToTtsChoice(
  choice: ResolverChoice | null,
  voice: CharacterVoice | undefined,
): ResolverChoice | null {
  if (!hasCharacterVoice(voice)) return choice;

  const targetAdapterId = ttsAdapterIdForProvider(voice.provider) ?? choice?.adapterId ?? TTS_GOOGLE_ID;
  const baseSettings =
    choice !== null &&
    choice.adapterId === targetAdapterId &&
    typeof choice.settings === 'object' &&
    choice.settings !== null
      ? { ...(choice.settings as Record<string, unknown>) }
      : {};

  if (voice.model !== undefined) baseSettings.model = voice.model;
  if (voice.voice !== undefined) baseSettings.voice = voice.voice;
  const instructions = formatVoiceInstructions(voice.instructions);
  if (instructions !== undefined) baseSettings.instructions = instructions;

  // The character is not part of the stored revision: its voice is, so a changed character gets a new
  // adapter instead of the one made with the voice before it (PANT-2785).
  const digest = createHash('sha256')
    .update(JSON.stringify([targetAdapterId, baseSettings]))
    .digest('hex')
    .slice(0, 12);
  return {
    adapterId: targetAdapterId,
    settings: baseSettings,
    revision: `${choice?.revision ?? 1}+voice-${digest}`,
  };
}

/**
 * Wraps a `choose` function so `tts` resolution applies the receptionist's installed character voice
 * when one is present, and leaves all other capabilities and characters without a voice untouched.
 * A role paired with an assistant speaks with the assistant's voice instead, on every role it holds
 * (PANT-3338); its own character's voice is not used then.
 */
export function withCharacterVoice<
  TChoose extends (scopeId: string, capability: string) => ResolverChoice | null | Promise<ResolverChoice | null>,
>(home: HomePath, inner: TChoose): TChoose {
  return (async (scopeId: string, capability: string) => {
    const base = await inner(scopeId, capability);
    if (capability !== 'tts') return base;
    const parsed = parseSlug(scopeId);
    if (!parsed.ok) return base;
    const paired = await pairedPresence(home, parsed.slug);
    const voice = paired === undefined ? readInstalledCharacter(home, parsed.slug)?.manifest.voice : paired.voice;
    return applyCharacterVoiceToTtsChoice(base, voice);
  }) as TChoose;
}

/** The scope of one assistant's voice on one role (PANT-3386): a resolver key, never a receptionist slug. */
export function assistantVoiceScope(role: string, assistant: string): string {
  return JSON.stringify([role, assistant]);
}

/** Whether a resolver scope id is an `assistantVoiceScope` (a JSON pair) rather than a receptionist slug. */
export function isAssistantVoiceScope(scopeId: string): boolean {
  return scopeId.startsWith('[');
}

/** The role of an `assistantVoiceScope`, whose own settings and secrets the voice uses. */
export function roleOfVoiceScope(scopeId: string): string {
  return (JSON.parse(scopeId) as [string, string])[0];
}

/**
 * The `tts` choice of a role spoken in one assistant's voice (PANT-3386): a mixed role whose call picked an
 * assistant other than its default speaks that call with the picked one's voice. Scope ids are
 * `assistantVoiceScope`; an assistant the role does not allow, or one without a voice, keeps the role's choice.
 */
export function assistantVoiceChoose<
  TChoose extends (scopeId: string, capability: string) => ResolverChoice | null | Promise<ResolverChoice | null>,
>(home: HomePath, inner: TChoose): (scopeId: string, capability: string) => Promise<ResolverChoice | null> {
  return async (scopeId, capability) => {
    if (capability !== 'tts') return null;
    const [role, assistant] = JSON.parse(scopeId) as [string, string];
    const base = await inner(role, capability);
    const presence = await assistantPresence(home, role, assistant);
    return applyCharacterVoiceToTtsChoice(base, presence?.voice);
  };
}

/** Resolved voice settings for the joinly meeting bot (`--tts google --tts-arg ...`). */
export interface MeetingBotVoiceSpec {
  provider: 'google';
  voiceName: string;
  modelName: string;
}

/**
 * Extracts the joinly meeting-bot Google voice spec from an installed character, or `undefined`
 * when the character has no Google/Gemini voice configured.
 */
export function meetingBotVoiceOf(character: InstalledCharacter | null): MeetingBotVoiceSpec | undefined {
  return meetingBotVoiceFrom(character?.manifest.voice);
}

/** The joinly meeting-bot Google voice spec for a voice (a character's or an assistant's), if it is Google's. */
export function meetingBotVoiceFrom(voice: CharacterVoice | undefined): MeetingBotVoiceSpec | undefined {
  if (!hasCharacterVoice(voice)) return undefined;
  const adapterId = ttsAdapterIdForProvider(voice.provider);
  if (adapterId !== undefined && adapterId !== TTS_GOOGLE_ID) return undefined;
  if (voice.voice === undefined) return undefined;
  return {
    provider: 'google',
    voiceName: voice.voice,
    modelName: voice.model ?? GOOGLE_SPEECH_MODELS[0],
  };
}

/** Path to `<home>/receptionists/<slug>/meeting-bot.env` after checking slug containment. */
export function meetingBotEnvPath(home: HomePath, slug: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug);
  if (!dir.ok) throw new Error(dir.reason);
  return join(dir.dir, ENV_FILE_NAME);
}

/**
 * Writes `<home>/receptionists/<slug>/meeting-bot.env` with mode `0600` so the printed `docker run`
 * command can pass `--env-file` without ever putting an API key on the command line.
 */
export function writeMeetingBotEnvFile(home: HomePath, slug: string, apiKey: Secret | undefined): string {
  const filePath = meetingBotEnvPath(home, slug);
  mkdirSync(dirname(filePath), { recursive: true, mode: DIR_MODE });
  const content =
    apiKey === undefined
      ? '# Set GOOGLE_API_KEY and GEMINI_API_KEY for the meeting bot speech provider.\n'
      : `GOOGLE_API_KEY=${apiKey.reveal()}\nGEMINI_API_KEY=${apiKey.reveal()}\n`;
  writeFileSync(filePath, content, { mode: FILE_MODE });
  chmodSync(filePath, FILE_MODE);
  return filePath;
}

/** Removes `<home>/receptionists/<slug>/meeting-bot.env` when present. */
export function removeMeetingBotEnvFile(home: HomePath, slug: string): void {
  const filePath = meetingBotEnvPath(home, slug);
  if (existsSync(filePath)) rmSync(filePath, { force: true });
}
