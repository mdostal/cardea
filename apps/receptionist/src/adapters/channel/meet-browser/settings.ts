// What `channel.meet-browser` is pinned to and where it may be (j3-browser-join, D33).
//
// The bot is joinly (MIT), a separate service the operator starts with one printed command. It hears
// meetings and asks nobody who they are, so it is bound to, and only ever looked for on, this machine.
import { isIP } from 'node:net';
import { z } from 'zod';
import { DISPLAY_CHOICES } from './display.js';

export const MEET_BROWSER_ID = 'channel.meet-browser';

/** The release this adapter was written against. */
export const MEETING_BOT_VERSION = '0.5.4';
/** That release by digest (amd64 and arm64): a tag can move, this cannot. */
export const MEETING_BOT_IMAGE =
  'ghcr.io/joinly-ai/joinly@sha256:d19ca294eb24625d69d8069d0168cb5214af3652fbf721eb07480177eb4b9ea0';

export const DEFAULT_BOT_URL = 'http://127.0.0.1:8765';
/** The port the service has inside its container. */
const BOT_PORT = 8000;

/** Thrown for an address that is not this machine's. It names the rule, never the address. */
export class NotLoopbackError extends Error {
  constructor() {
    super(`${MEET_BROWSER_ID}: the meeting bot must be at a loopback address of this machine (127.0.0.1)`);
    this.name = 'NotLoopbackError';
  }
}

/** True for `http://` on 127.0.0.0/8, ::1 or localhost. */
export function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const here = host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
  return url.protocol === 'http:' && here && url.username === '' && url.password === '';
}

function isBotAddress(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return isLoopbackUrl(url) && url.pathname === '/' && url.search === '' && url.hash === '';
}

/**
 * `extension`: the receptionist's ordinary Chrome, signed in once by the operator, joins through the Cardea
 * extension (D96). `attach`: a normal Chrome Cardea steers over a loopback port. `launch`: a Chrome under
 * test control.
 */
export const GOOGLE_MEET_CHROME_MODES = ['extension', 'attach', 'launch'] as const;
export type GoogleMeetChromeMode = (typeof GOOGLE_MEET_CHROME_MODES)[number];

/** What the Google Meet camera draws: the character's images, or its live 3D face. */
export const MEET_CAMERA_MODES = ['stills', 'character.live-face'] as const;
export type MeetCameraMode = (typeof MEET_CAMERA_MODES)[number];

/**
 * How the receptionist hears and speaks in a Google Meet. `captions`: Meet's captions are the turns and the
 * receptionist's lines are spoken into the meeting. `voice_runtime`: with LiveKit as the voice runtime, the
 * bot page joins a LiveKit room of its own, publishes what the meeting hears there and plays the agent's
 * voice into the meeting (s1-livekit-meetings); captions still name who spoke.
 */
export const MEET_SPEECH_MODES = ['captions', 'voice_runtime'] as const;
export type MeetSpeechMode = (typeof MEET_SPEECH_MODES)[number];

export const MeetBrowserSettingsSchema = z.strictObject({
  /** Where the bot listens. The name says the rule, because a refusal names the setting only. */
  google_account: z.email().toLowerCase().optional(),
  loopback_url: z
    .string()
    .max(100)
    .refine(isBotAddress, 'must be an http loopback address of this machine, such as http://127.0.0.1:8765')
    .default(DEFAULT_BOT_URL),
  /**
   * How Google Meet is opened. `extension` (D96): Cardea starts the receptionist's own Google
   * Chrome, an ordinary one with no automation, test or debugging switch, and the Cardea extension the
   * operator loaded in it once joins the meeting with the profile's own sign-in. `attach` (default): Cardea steers
   * that Chrome through a control port only this machine can reach (PANT-2851). `launch`: Chrome is started
   * under test control, which Google turns away; for tests only.
   */
  google_meet_chrome: z.enum(GOOGLE_MEET_CHROME_MODES).default('attach'),
  /** The loopback port the Cardea extension connects to Cardea on, in extension mode. Omit for a free port. */
  extension_port: z.number().int().min(1024).max(65_535).optional(),
  /**
   * What the Google Meet camera draws. `stills` (the default): what each assistant's face is set to, picture,
   * 2D or 3D (`cardea assistants face`, PANT-3429). `character.live-face`: the 3D face for every assistant, with
   * the 2D art or the images whenever a frame misses the 15 fps budget; for trying a test model (PANT-3170).
   */
  meet_camera: z.enum(MEET_CAMERA_MODES).default('stills'),
  /** How it hears and speaks in Google Meet (`MEET_SPEECH_MODES`); `captions` is today's way and the default. */
  speech: z.enum(MEET_SPEECH_MODES).default('captions'),
  /**
   * Where the Google Meet Chrome draws (display.ts, PANT-3218). `auto` (the default): the service's hidden
   * display, gamescope's headless backend where there is a Vulkan device, else Xvfb, and the service's own
   * DISPLAY last when `display_existing_ok` allows it; never the desktop. `gamescope-headless` or `xvfb`:
   * only that one. `existing`: the service's own DISPLAY, as on a server image, only with
   * `display_existing_ok`. `desktop`: the operator's desktop, where the window shows; chosen at the terminal.
   */
  display: z.enum(DISPLAY_CHOICES).default('auto'),
  /** True only where the service's DISPLAY is not a person's screen, such as a server image with its own. */
  display_existing_ok: z.boolean().default(false),
});
export type MeetBrowserSettings = z.infer<typeof MeetBrowserSettingsSchema>;

/** Optional character voice configuration for the joinly browser bot. */
export interface BotVoiceConfig {
  /** TTS provider name accepted by joinly (`--tts`), e.g. `google`. */
  provider: 'google';
  /** Prebuilt voice name (`--tts-arg voice_name=<voice>`), e.g. `Puck`. */
  voiceName: string;
  /** Speech model name (`--tts-arg model_name=<model>`), e.g. `gemini-2.5-flash-preview-tts`. */
  modelName: string;
  /** Path to the 0600 env file under the home holding the speech key (`--env-file`). */
  envFile: string;
}

function shellArg(value: string): string {
  return /^[a-zA-Z0-9_./:@=-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/** The one command that starts the bot for `botUrl`, bound to this machine only. */
export function startCommand(botUrl: string, voice?: BotVoiceConfig): string {
  const { hostname, port } = new URL(botUrl);
  const host = hostname === 'localhost' ? '127.0.0.1' : hostname;
  if (voice === undefined) {
    return `docker run --rm -d --name cardea-meeting-bot -p ${host}:${port || '80'}:${BOT_PORT} ${MEETING_BOT_IMAGE}`;
  }
  return [
    'docker run --rm -d --name cardea-meeting-bot',
    `--env-file ${shellArg(voice.envFile)}`,
    `-p ${host}:${port || '80'}:${BOT_PORT}`,
    MEETING_BOT_IMAGE,
    `--tts ${shellArg(voice.provider)}`,
    `--tts-arg voice_name=${shellArg(voice.voiceName)}`,
    `--tts-arg model_name=${shellArg(voice.modelName)}`,
  ].join(' ');
}

/** What the operator reads before the joiner is added. */
export function setupText(botUrl: string, voice?: BotVoiceConfig): string {
  return [
    'This way in opens the meeting link in a browser that runs on this machine, in a separate program: joinly, open source (MIT).',
    'It needs a container runtime such as Docker or Podman, about 2.5 GB of disk and a machine that can run a browser with sound. It joins one meeting at a time.',
    'Cardea does not start, stop or download it. Start it yourself with this command, in another terminal:',
    '',
    `  ${startCommand(botUrl, voice)}`,
    '',
    ...(voice === undefined
      ? []
      : [
          `With a character voice (${voice.voiceName} on ${voice.provider}), the bot sends the receptionist’s own words, and nothing callers say, to that speech provider using the key in ${voice.envFile}.`,
        ]),
    'It joins as a guest with a name that says it is an AI assistant, and signs in to no account of yours.',
    'Some meeting services do not allow automated participants, and they change their pages: check their terms, and prefer dial-in where a meeting has a number.',
    'The bot has no password. While it runs, any program on this machine can use it, so do not open its port to other machines.',
  ].join('\n');
}
