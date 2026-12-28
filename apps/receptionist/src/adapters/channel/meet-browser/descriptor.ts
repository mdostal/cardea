// The `channel.meet-browser` descriptor (j3-browser-join): an optional scoped Google credential, and the step that says what to start. It is added with `meetings.joiners.add` and
// never chosen as the receptionist's phone channel.

import { existsSync } from 'node:fs';
import type { AdapterDescriptor, Scope, TtsAdapter } from '@cardea/conversation';
import type { CharacterState } from '../../../character/format.js';
import type { LiveChannelAdapter } from '../../../contracts/index.js';
import type { StreamingStt } from '../../../contracts/meeting.js';
import type { LiveChatLine } from '../../../meetings/chat/types.js';
import type { CheckedJoiner, JoinerCheck } from '../../../meetings/joiner-check.js';
import { profileAccount } from './account.js';
import { openAttachedChrome, ProfileInUseError, proveDisplay } from './attach.js';
import type { MeetCameraConfig } from './camera.js';
import { chromeForScope, openChrome, profileReady } from './chrome.js';
import { connectBot, loopbackFetch, type OpenWire } from './client.js';
import {
  DISPLAY_ADAPTERS,
  DISPLAY_CHOICES,
  type DisplayAdapterId,
  type DisplayHold,
  holdDisplay,
  NoDisplayError,
  PLANNED_DISPLAY_ADAPTERS,
} from './display.js';
import { writeExtension } from './extension/bundle.js';
import {
  type ExtensionChrome,
  ExtensionMissingError,
  extensionSteps,
  openExtensionChrome,
  signInSteps,
} from './extension/chrome.js';
import {
  type GoogleMeetCameraCopy,
  type GoogleMeetLiveKit,
  type GoogleMeetRoomSound,
  type GoogleMeetVoiceCopy,
  googleMeet,
  type MeetBrowser,
} from './google-meet.js';
import type { JoinErrorInfo } from './join-error.js';
import {
  BOT_TOOLS,
  createMeetBrowserJoiner,
  type JoinerClock,
  type MeetBrowserJoiner,
  ONLY_MEETINGS,
} from './joiner.js';
import {
  type BotVoiceConfig,
  DEFAULT_BOT_URL,
  type GoogleMeetChromeMode,
  MEET_BROWSER_ID,
  MEET_SPEECH_MODES,
  MEETING_BOT_VERSION,
  MeetBrowserSettingsSchema,
  type MeetCameraMode,
  setupText,
  startCommand,
} from './settings.js';

const HEALTH_MS = 3_000;
const USABLE_MS = 45_000;

const realClock: JoinerClock = {
  now: Date.now,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface MeetBrowserOptions {
  /** Test seams. Production leaves them unset. */
  openWire?: OpenWire;
  onChat?: (scope: Scope, meetingId: string, lines: LiveChatLine[]) => Promise<void>;
  clock?: JoinerClock;
  /** Optional hook that resolves the receptionist's character voice and 0600 env file for the bot. */
  tts?: (scope: Scope) => Promise<TtsAdapter | undefined>;
  stt?: (scope: Scope) => Promise<StreamingStt | 'realtime' | undefined>;
  resolveVoice?: (scope: Scope) => Promise<BotVoiceConfig | undefined> | BotVoiceConfig | undefined;
  /** Optional hook that resolves the receptionist's character camera payload for Google Meet. */
  camera?: (scope: Scope, mode: MeetCameraMode) => Promise<MeetCameraConfig | undefined> | MeetCameraConfig | undefined;
  /** Optional hook that subscribes to `character.state` events for this receptionist. */
  subscribeCharacterState?: (scope: Scope, onState: (state: CharacterState) => void) => () => void;
  /**
   * Optional hook that takes the operator's copy of the meeting camera, in memory (s20-camera-mirror), and
   * the room picture too when the receptionist's `meetings.room_picture` is `ask` (s20-room-picture).
   */
  cameraCopy?: (scope: Scope) => Promise<GoogleMeetCameraCopy | undefined> | GoogleMeetCameraCopy | undefined;
  /** Optional hook that takes the operator's copy of the character's voice, in memory (s20-voice-listen). */
  voiceCopy?: (scope: Scope) => GoogleMeetVoiceCopy | undefined;
  /** Optional hook that gives the receptionist's room sound for a Google Meet (D79). */
  roomSound?: (scope: Scope) => GoogleMeetRoomSound | undefined;
  /**
   * Optional hook that gives the receptionist's LiveKit meeting rooms (`speech: voice_runtime`,
   * s1-livekit-meetings); undefined when LiveKit is not the receptionist's voice runtime.
   */
  liveKit?: (scope: Scope) => GoogleMeetLiveKit | undefined;
  /** The service environment the display reads PATH and DISPLAY from. Test seam; default process.env. */
  env?: NodeJS.ProcessEnv;
  /** Test seam: how the service's display is held. Production shares one display (`holdDisplay`). */
  holdDisplay?: typeof holdDisplay;
  /** Test seam: how a display is proved by starting Chrome on it (`proveDisplay`). */
  proveDisplay?: typeof proveDisplay;
  /** Test seam: how extension mode opens the receptionist's Chrome (`openExtensionChrome`). */
  openExtensionChrome?: typeof openExtensionChrome;
  /** Told once about a Google Meet join that failed for a cause Cardea does not know: class and cleaned message. */
  onJoinError?: (scope: Scope, info: JoinErrorInfo) => void;
}

/** What `cardea doctor` says about the display the Meet Chrome draws on. */
export function displayText(adapter: DisplayAdapterId): string {
  return adapter === 'desktop'
    ? 'Chrome opened on this desktop (display is desktop), where its window shows.'
    : `Chrome opened on the service's hidden display (${adapter}), which never shows on this screen.`;
}

/** How a Google Meet is heard and spoken: Meet's captions and the character voice, or the voice runtime. */
export const SPEECH_STEP = {
  id: 'speech',
  title: 'How the receptionist hears and speaks in Google Meet',
  help: [
    "- captions (the default): it reads Meet's captions and speaks with the character voice.",
    "- voice_runtime: it hears and speaks through the receptionist's voice runtime (LiveKit). The Meet tab joins a LiveKit room of this machine, sends it what the other people in the meeting say and plays the answer; the receptionist never hears itself. Without LiveKit running, the meeting falls back to captions.",
  ].join('\n'),
  fields: [
    {
      name: 'speech',
      label: 'Speech in Google Meet',
      kind: 'choice',
      required: false,
      choices: MEET_SPEECH_MODES,
    },
  ],
} as const satisfies AdapterDescriptor<'channel'>['wizardSteps'][number];

/** The wizard step of the `display` capability: one choice, with every adapter and the planned ones (D90). */
export const DISPLAY_STEP = {
  id: 'display',
  title: 'Where Chrome draws for Google Meet',
  help: [
    "Chrome needs a display. Cardea starts a hidden one of its own, once for the whole service, shared by every receptionist's Chrome profile; nothing of it shows on your screen.",
    ...DISPLAY_ADAPTERS.map((adapter) => `- ${adapter.id}: ${adapter.title}. ${adapter.summary}`),
    ...PLANNED_DISPLAY_ADAPTERS.map((adapter) => `- ${adapter.id}: ${adapter.title} (planned, ${adapter.ticket}).`),
    'auto (the default) tries gamescope-headless where there is a Vulkan device, then xvfb, then existing when display_existing_ok is true. It never chooses desktop. Changing the display needs your approval at the terminal, and desktop can only be chosen there.',
  ].join('\n'),
  fields: [
    {
      name: 'display',
      label: 'Display for the Meet Chrome',
      kind: 'choice',
      required: false,
      choices: DISPLAY_CHOICES,
    },
    {
      name: 'display_existing_ok',
      label: "The service's own DISPLAY is not a person's screen",
      kind: 'boolean',
      required: false,
    },
  ],
  check(answers) {
    if (answers.display === 'existing' && answers.display_existing_ok !== true) {
      return 'display existing needs display_existing_ok set to true, on a machine whose service has a display of its own.';
    }
    return undefined;
  },
} as const satisfies AdapterDescriptor<'channel'>['wizardSteps'][number];

interface BotHealth {
  status?: unknown;
  tts?: {
    provider?: unknown;
    voice_name?: unknown;
    model_name?: unknown;
  };
}

/** Asks the bot whether it is there and, for `usable`, opens one connection and reads what it offers. */
export async function checkBot(
  botUrl: string,
  depth: 'reachable' | 'usable',
  openWire?: OpenWire,
  expectedVoice?: BotVoiceConfig,
): Promise<JoinerCheck> {
  const start = startCommand(botUrl, expectedVoice);
  const fix = `Start it with: ${start}`;
  try {
    const response = await loopbackFetch(new URL('/health', botUrl), { signal: AbortSignal.timeout(HEALTH_MS) });
    const health = response.ok ? ((await response.json()) as BotHealth | null) : null;
    if (health?.status !== 'healthy') {
      return { ok: false, reason: 'something else answers at the address of the meeting bot on this machine.', fix };
    }
    if (expectedVoice !== undefined && health.tts !== undefined) {
      const runningProvider = typeof health.tts.provider === 'string' ? health.tts.provider : undefined;
      const runningVoice = typeof health.tts.voice_name === 'string' ? health.tts.voice_name : undefined;
      const runningModel = typeof health.tts.model_name === 'string' ? health.tts.model_name : undefined;
      if (
        runningProvider !== expectedVoice.provider ||
        runningVoice !== expectedVoice.voiceName ||
        runningModel !== expectedVoice.modelName
      ) {
        const runningDesc = runningVoice ?? runningProvider ?? 'another voice';
        return {
          ok: false,
          reason: `the running meeting bot speaks with ${runningDesc} instead of the character's voice (${expectedVoice.voiceName} on ${expectedVoice.modelName}).`,
          fix: `Restart it with: docker stop cardea-meeting-bot && ${start}`,
        };
      }
    }
  } catch {
    return { ok: false, reason: 'the meeting bot is not reachable on this machine.', fix };
  }
  if (depth === 'reachable') return { ok: true };
  try {
    const wanted = { botUrl, displayName: 'Cardea (AI assistant)', ...(openWire === undefined ? {} : { openWire }) };
    const bot = await connectBot(wanted, { timeoutMs: USABLE_MS });
    try {
      const tools = await bot.tools({ timeoutMs: HEALTH_MS });
      if (Object.values(BOT_TOOLS).every((name) => tools.includes(name))) return { ok: true };
    } finally {
      await bot.close();
    }
  } catch {
    return {
      ok: false,
      reason: 'the meeting bot answers, but it could not open a browser in time. Its container may need more memory.',
      fix,
    };
  }
  return {
    ok: false,
    reason: `the meeting bot is not the version this Cardea works with (${MEETING_BOT_VERSION}).`,
    fix,
  };
}

/** What the operator reads about how Cardea opens Google Meet. */
export function meetChromeText(mode: GoogleMeetChromeMode): string[] {
  if (mode === 'extension')
    return [
      "Google Meet joins through the Cardea extension in the receptionist's own Chrome profile: an ordinary Chrome with no automation, test or debugging switch.",
      'Sign in to the Google account once in that profile, and load the Cardea extension there once (cardea doctor prints the folder and the steps). Your Google sign-in stays in Chrome; Cardea never reads it.',
      'The extension can only open and act in Google Meet windows it opened for Cardea, and talks only to Cardea on this machine (127.0.0.1).',
      "Leave the receptionist's Chrome window closed before a meeting; Cardea starts it and closes it again.",
    ];
  return mode === 'attach'
    ? [
        'For each meeting, Cardea opens that same Chrome itself: an ordinary Chrome window, not a test browser.',
        'It steers the window through a control port that only this machine can reach (127.0.0.1), and closes the window, and the port with it, when the meeting ends.',
        'Leave the sign-in window closed before a meeting; Cardea cannot use the profile while another window has it open.',
      ]
    : [
        'Google Meet is set to open Chrome under test control. Google turns such browsers away; use this for tests only.',
      ];
}

export type MeetBrowserChannel = LiveChannelAdapter & MeetBrowserJoiner & CheckedJoiner;

export function meetBrowserDescriptor(opts: MeetBrowserOptions = {}): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: MEET_BROWSER_ID,
    capability: 'channel',
    title: 'Meetings by link (browser bot)',
    summary:
      'Joins a Zoom, Google Meet or Teams meeting by its link, using local Chrome for Meet and joinly for Zoom and Teams.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: MeetBrowserSettingsSchema,
    secrets: [
      {
        name: 'GOOGLE_PASSWORD',
        purpose: 'Sign in the dedicated Google profile (joiner.google_password).',
        required: false,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [
      {
        id: 'bot',
        title: 'Joining meetings by link',
        help: [
          ...meetChromeText('attach'),
          'In attach mode (google_meet_chrome attach) set google_account and bind joiner.google_password for hidden sign-in.',
          '',
          'For Zoom and Teams:',
          setupText(DEFAULT_BOT_URL),
        ].join('\n'),
        fields: [
          {
            name: 'GOOGLE_PASSWORD',
            kind: 'secret',
            label: 'joiner.google_password (optional, leave blank for an injected secret)',
            required: false,
          },
        ],
      },
      DISPLAY_STEP,
      SPEECH_STEP,
    ],
    async doctor() {
      return [
        {
          level: 'ok',
          message: `${MEET_BROWSER_ID}: Google sign-in is checked per profile; the bot itself is checked apart.`,
        },
        {
          level: 'ok',
          message: `${MEET_BROWSER_ID}: with speech voice_runtime a Google Meet is heard and spoken through LiveKit, room sound included; without LiveKit running it uses captions.`,
        },
      ];
    },
    async create(scope, settings): Promise<MeetBrowserChannel> {
      const {
        google_account: account,
        loopback_url: botUrl,
        google_meet_chrome: mode,
        meet_camera: cameraMode,
        display: choice,
        display_existing_ok: existingOk,
        extension_port: port = 0,
        speech,
      } = MeetBrowserSettingsSchema.parse(settings ?? {});
      const { openWire, clock = realClock, resolveVoice, env = process.env } = opts;
      const prove = opts.proveDisplay ?? proveDisplay;
      // The service's one display, shared with every other receptionist: started at the first Google Meet
      // join, reused after, started again if it died, stopped when the last joiner holding it is disposed
      // (service shutdown). Launch mode never gets it.
      const display: DisplayHold = (opts.holdDisplay ?? holdDisplay)({ choice, existingOk, env });
      const voice = await resolveVoice?.(scope);
      const tts = async () => opts.tts?.(scope);
      const openExtension = (dir: string) => (opts.openExtensionChrome ?? openExtensionChrome)(dir, { port, display });
      // The folder the operator loads: written when setup names it or Chrome opens, never at create, which
      // also runs to validate settings before the receptionist's folder is there.
      const extensionFolder = () =>
        mode === 'extension' && scope.dir && existsSync(scope.dir) ? writeExtension(scope.dir, port).folder : undefined;
      const attachedAccount = profileAccount(
        scope.dir,
        mode === 'attach' && choice !== 'desktop' ? account : undefined,
        () => openAttachedChrome(scope.dir, display),
        () => scope.secrets.get('GOOGLE_PASSWORD'),
      );
      /** In extension mode the profile's sign-in is read from Meet by the extension; D102 is attach only. */
      async function extensionAccount(_signIn: boolean, current?: MeetBrowser) {
        let chrome = current as ExtensionChrome | undefined;
        let status: 'signed_in' | 'signed_out' | 'unknown' = 'unknown';
        try {
          chrome ??= await openExtension(scope.dir);
          status = await chrome.account();
        } catch {
          /* unknown */
        } finally {
          if (!current) await chrome?.close().catch(() => {});
        }
        return { status, checked_at: new Date().toISOString() };
      }
      const accountStatus = mode === 'extension' ? extensionAccount : attachedAccount;
      const opener =
        mode === 'launch'
          ? openChrome
          : mode === 'extension'
            ? openExtension
            : (dir: string) => openAttachedChrome(dir, display);
      const joiner = createMeetBrowserJoiner({
        botUrl,
        clock,
        meet: googleMeet(
          scope.dir,
          tts,
          clock,
          opener,
          {
            ...(mode !== 'launch' && opts.onChat
              ? { onChat: async (id: string, lines: LiveChatLine[]) => opts.onChat?.(scope, id, lines) }
              : {}),
            resolveCamera: () => opts.camera?.(scope, cameraMode),
            ...(opts.subscribeCharacterState === undefined
              ? {}
              : { subscribeState: (fn) => opts.subscribeCharacterState?.(scope, fn) ?? (() => {}) }),
            ...(opts.cameraCopy === undefined ? {} : { openCameraCopy: () => opts.cameraCopy?.(scope) }),
            ...(opts.voiceCopy === undefined ? {} : { openVoiceCopy: () => opts.voiceCopy?.(scope) }),
          },
          opts.roomSound?.(scope),
          async () => opts.stt?.(scope),
          mode === 'extension'
            ? async (browser) => (await extensionAccount(false, browser)).status !== 'signed_out'
            : async (browser) => (await accountStatus(true, browser)).status === 'signed_in',
          (info) => opts.onJoinError?.(scope, info),
          speech === 'voice_runtime' ? opts.liveKit?.(scope) : undefined,
        ),
        ...(openWire === undefined ? {} : { openWire }),
      });
      const login = () => `cardea meetings joiners sign_in ${scope.id}`;
      return {
        ...joiner,
        accountStatus,
        async dispose() {
          try {
            await joiner.dispose();
          } finally {
            await display.release();
          }
        },
        traits: Object.freeze({ kind: 'live', features: Object.freeze(['can_join_meeting'] as const) }),
        setup: () => {
          const folder = extensionFolder();
          return [
            'For Meet, approve sign-in after adding the browser joiner.',
            mode === 'extension' ? scope.dir && signInSteps(scope.dir) : scope.dir && login(),
            ...(folder ? [extensionSteps(scope.dir, folder)] : []),
            ...meetChromeText(mode),
            'For Zoom and Teams only, use joinly.',
            setupText(botUrl, voice),
          ].join('\n');
        },
        async check(depth) {
          if (account && mode === 'attach' && choice !== 'desktop' && depth !== 'reachable') return { ok: true };
          const ready = scope.dir && profileReady(scope.dir);
          const chrome = scope.dir && chromeForScope(scope.dir);
          if (ready && chrome && mode === 'extension' && depth !== 'reachable') {
            // Starts the receptionist's Chrome as a meeting would: the extension must connect from it, and
            // Meet must show the profile signed in. Each failure says what the operator does about it.
            const meet = await openExtension(scope.dir).then(
              async (opened) => {
                try {
                  const status = await opened.account();
                  if (status === 'unknown')
                    return {
                      ok: false as const,
                      reason: "The receptionist's Google sign-in status is unknown.",
                      fix: signInSteps(scope.dir),
                    };
                  return status === 'signed_out'
                    ? {
                        ok: false as const,
                        reason:
                          "the receptionist's Chrome profile is signed out of Google, so Google Meet would not let it in.",
                        fix: signInSteps(scope.dir),
                      }
                    : { ok: true as const };
                } finally {
                  await opened.close();
                }
              },
              (error: unknown) =>
                error instanceof ProfileInUseError
                  ? {
                      ok: false as const,
                      reason: error.message,
                      fix: 'Close the sign-in window and run cardea doctor again.',
                    }
                  : error instanceof ExtensionMissingError
                    ? { ok: false as const, reason: `${error.message}.`, fix: error.fix }
                    : error instanceof NoDisplayError
                      ? {
                          ok: false as const,
                          reason: `Google Meet has no display for Chrome: ${error.reason}`,
                          fix: error.fix,
                        }
                      : {
                          ok: false as const,
                          reason: "the receptionist's Chrome did not start.",
                          fix: 'Run google-chrome-stable --version to check Chrome runs on this machine, then run cardea doctor again.',
                        },
            );
            if (!meet.ok) return meet;
            if ((await tts())?.formats.length)
              return {
                ok: true,
                says: "Google Meet has the receptionist's signed-in Chrome with the Cardea extension, and a voice. Zoom and Teams need joinly separately.",
              };
          }
          if (ready && chrome && mode !== 'launch') {
            // Google Meet is set up here. The display is proved by starting Chrome on it, not by finding
            // a program: a throwaway profile, closed again. Nothing is installed or changed.
            const shown = await display.acquire().then(
              async (running) =>
                (await prove(chrome, running.env))
                  ? { ok: true as const, adapter: running.adapter }
                  : {
                      ok: false as const,
                      reason: `Chrome did not start on the display (${running.adapter}).`,
                      fix: 'Run google-chrome-stable --version to check Chrome runs on this machine, or choose another display.',
                    },
              (error: unknown) =>
                error instanceof NoDisplayError
                  ? { ok: false as const, reason: error.reason, fix: error.fix }
                  : {
                      ok: false as const,
                      reason: 'the display did not start.',
                      fix: 'Run cardea doctor again; if it fails again, choose another display.',
                    },
            );
            if (!shown.ok) {
              return { ok: false, reason: `Google Meet has no display for Chrome: ${shown.reason}`, fix: shown.fix };
            }
            if ((await tts())?.formats.length) {
              return {
                ok: true,
                says: `Google Meet has a local Chrome profile and voice. ${displayText(shown.adapter)} Zoom and Teams need joinly separately.`,
              };
            }
          }
          const bot = await checkBot(botUrl, depth === 'reachable' ? depth : 'usable', openWire, voice);
          if (bot.ok || !scope.dir) return bot;
          return {
            ...bot,
            fix:
              mode === 'extension'
                ? `For Google Meet, set up TTS and sign in once: ${signInSteps(scope.dir)} For Zoom or Teams: ${bot.fix}`
                : `For Google Meet, set up TTS and approve hidden sign-in: ${login()} For Zoom or Teams: ${bot.fix}`,
          };
        },
        run: () => Promise.reject(new Error(ONLY_MEETINGS)),
        forward: () => Promise.reject(new Error(ONLY_MEETINGS)),
      };
    },
  };
}
