// The `channel.meet-browser` descriptor (j3-browser-join): one optional setting, no secret (the bot has
// none to ask for), and the step that says what to start. It is added with `meetings.joiners.add` and
// never chosen as the receptionist's phone channel.
import type { AdapterDescriptor } from '@cardea/conversation';
import type { LiveChannelAdapter } from '../../../contracts/index.js';
import type { CheckedJoiner, JoinerCheck } from '../../../meetings/joiner-check.js';
import { connectBot, loopbackFetch, type OpenWire } from './client.js';
import {
  BOT_TOOLS,
  createMeetBrowserJoiner,
  type JoinerClock,
  type MeetBrowserJoiner,
  ONLY_MEETINGS,
} from './joiner.js';
import {
  DEFAULT_BOT_URL,
  MEET_BROWSER_ID,
  MEETING_BOT_VERSION,
  MeetBrowserSettingsSchema,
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
  clock?: JoinerClock;
}

/** Asks the bot whether it is there and, for `usable`, opens one connection and reads what it offers. */
export async function checkBot(
  botUrl: string,
  depth: 'reachable' | 'usable',
  openWire?: OpenWire,
): Promise<JoinerCheck> {
  const fix = `Start it with: ${startCommand(botUrl)}`;
  try {
    const response = await loopbackFetch(new URL('/health', botUrl), { signal: AbortSignal.timeout(HEALTH_MS) });
    const health = response.ok ? ((await response.json()) as { status?: unknown } | null) : null;
    if (health?.status !== 'healthy') {
      return { ok: false, reason: 'something else answers at the address of the meeting bot on this machine.', fix };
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

export type MeetBrowserChannel = LiveChannelAdapter & MeetBrowserJoiner & CheckedJoiner;

export function meetBrowserDescriptor(opts: MeetBrowserOptions = {}): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: MEET_BROWSER_ID,
    capability: 'channel',
    title: 'Meetings by link (browser bot)',
    summary: 'Joins a Zoom, Google Meet or Teams meeting by its link, through a browser bot you run on this machine.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: MeetBrowserSettingsSchema,
    secrets: [],
    wizardSteps: [{ id: 'bot', title: 'Joining meetings by link', help: setupText(DEFAULT_BOT_URL), fields: [] }],
    async doctor() {
      return [{ level: 'ok', message: `${MEET_BROWSER_ID}: no secret to set; the bot itself is checked apart.` }];
    },
    async create(_scope, settings): Promise<MeetBrowserChannel> {
      const { loopback_url: botUrl } = MeetBrowserSettingsSchema.parse(settings ?? {});
      const { openWire, clock = realClock } = opts;
      const joiner = createMeetBrowserJoiner({ botUrl, clock, ...(openWire === undefined ? {} : { openWire }) });
      return {
        ...joiner,
        traits: Object.freeze({ kind: 'live', features: Object.freeze(['can_join_meeting'] as const) }),
        setup: () => setupText(botUrl),
        check: (depth) => checkBot(botUrl, depth === 'reachable' ? depth : 'usable', openWire),
        run: () => Promise.reject(new Error(ONLY_MEETINGS)),
        forward: () => Promise.reject(new Error(ONLY_MEETINGS)),
      };
    },
  };
}
