// The `channel.meet-browser` descriptor (j3-browser-join): one optional setting, no secret (the bot has
// none to ask for), and the step that says what to start. It is added with `meetings.joiners.add` and
// never chosen as the receptionist's phone channel.
import type { AdapterDescriptor, Scope, TtsAdapter } from '@cardea/conversation';
import type { CharacterState } from '../../../character/format.js';
import type { LiveChannelAdapter } from '../../../contracts/index.js';
import type { StreamingStt } from '../../../contracts/meeting.js';
import type { LiveChatLine } from '../../../meetings/chat/types.js';
import type { CheckedJoiner, JoinerCheck } from '../../../meetings/joiner-check.js';
import { openAttachedChrome } from './attach.js';
import type { MeetCameraConfig } from './camera.js';
import { openChrome, profileReady, signInCommand, stableChrome } from './chrome.js';
import { connectBot, loopbackFetch, type OpenWire } from './client.js';
import { type GoogleMeetRoomSound, googleMeet } from './google-meet.js';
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
  stt?: (scope: Scope) => Promise<StreamingStt | undefined>;
  resolveVoice?: (scope: Scope) => Promise<BotVoiceConfig | undefined> | BotVoiceConfig | undefined;
  /** Optional hook that resolves the receptionist's character camera payload for Google Meet. */
  camera?: (scope: Scope, mode: MeetCameraMode) => Promise<MeetCameraConfig | undefined> | MeetCameraConfig | undefined;
  /** Optional hook that subscribes to `character.state` events for this receptionist. */
  subscribeCharacterState?: (scope: Scope, onState: (state: CharacterState) => void) => () => void;
  /** Optional hook that gives the receptionist's room sound for a Google Meet (D79). */
  roomSound?: (scope: Scope) => GoogleMeetRoomSound | undefined;
}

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
    secrets: [],
    wizardSteps: [
      {
        id: 'bot',
        title: 'Joining meetings by link',
        help: [
          "For Google Meet: sign the receptionist's own Chrome profile in to its Google account once, by hand, with the Chrome command printed when this joiner is added. Cardea never types a Google password.",
          ...meetChromeText('attach'),
          '',
          'For Zoom and Teams:',
          setupText(DEFAULT_BOT_URL),
        ].join('\n'),
        fields: [],
      },
    ],
    async doctor() {
      return [{ level: 'ok', message: `${MEET_BROWSER_ID}: no secret to set; the bot itself is checked apart.` }];
    },
    async create(scope, settings): Promise<MeetBrowserChannel> {
      const {
        loopback_url: botUrl,
        google_meet_chrome: mode,
        meet_camera: cameraMode,
      } = MeetBrowserSettingsSchema.parse(settings ?? {});
      const { openWire, clock = realClock, resolveVoice } = opts;
      const voice = await resolveVoice?.(scope);
      const tts = async () => opts.tts?.(scope);
      const joiner = createMeetBrowserJoiner({
        botUrl,
        clock,
        meet: googleMeet(
          scope.dir,
          tts,
          clock,
          mode === 'launch' ? openChrome : openAttachedChrome,
          {
            ...(mode === 'attach' && opts.onChat
              ? { onChat: async (id: string, lines: LiveChatLine[]) => opts.onChat?.(scope, id, lines) }
              : {}),
            resolveCamera: () => opts.camera?.(scope, cameraMode),
            ...(opts.subscribeCharacterState === undefined
              ? {}
              : { subscribeState: (fn) => opts.subscribeCharacterState?.(scope, fn) ?? (() => {}) }),
          },
          opts.roomSound?.(scope),
          async () => opts.stt?.(scope),
        ),
        ...(openWire === undefined ? {} : { openWire }),
      });
      const login = () => signInCommand(scope.dir);
      return {
        ...joiner,
        traits: Object.freeze({ kind: 'live', features: Object.freeze(['can_join_meeting'] as const) }),
        setup: () =>
          [
            'For Google Meet, sign in by hand in this dedicated Chrome window, then close it.',
            scope.dir && login(),
            ...meetChromeText(mode),
            'For Zoom and Teams only, use joinly.',
            setupText(botUrl, voice),
          ].join('\n'),
        async check(depth) {
          const ready = scope.dir && profileReady(scope.dir);
          if (
            ready &&
            stableChrome() &&
            (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) &&
            (await tts())?.formats.length
          ) {
            return {
              ok: true,
              says: 'Google Meet has a local Chrome profile and voice. Check sign-in in the window. Zoom and Teams need joinly separately.',
            };
          }
          const bot = await checkBot(botUrl, depth === 'reachable' ? depth : 'usable', openWire, voice);
          if (bot.ok || !scope.dir) return bot;
          return {
            ...bot,
            fix: `For Google Meet, set up TTS and run this on a desktop, sign in and close Chrome: ${login()} For Zoom or Teams: ${bot.fix}`,
          };
        },
        run: () => Promise.reject(new Error(ONLY_MEETINGS)),
        forward: () => Promise.reject(new Error(ONLY_MEETINGS)),
      };
    },
  };
}
