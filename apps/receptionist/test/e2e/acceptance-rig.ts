// The whole receptionist for the acceptance of the meetings epic (J3-13): `cardea init`, the wizard and
// `cardea start` with every way into a meeting and every calendar of this build, each over its fake: the
// carrier behind the phone number, the browser bot on loopback, the hosted bot's service, the feed, the
// CalDAV server and the Google one. The runner's clock is the test's; the rest runs on this machine's.
// Placeholder names, example domains, invented meeting ids and fictional numbers only.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AdapterDescriptor, Secret } from '@cardea/conversation';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { MEET_BROWSER_ID } from '../../src/adapters/channel/meet-browser/settings.js';
import { HOSTED_SECRETS, MEET_HOSTED_ID } from '../../src/adapters/channel/meet-hosted/settings.js';
import type { ConversationEvent, MeetingStateEvent } from '../../src/events/types.js';
import { readOperatorToken } from '../../src/home/token.js';
import { PUBLIC_PING_BODY } from '../../src/http/public.js';
import { buildJoinerKinds } from '../../src/meetings/joiners.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import type { JoinKind } from '../../src/settings/schema.js';
import { readSettings, writeSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { fakeVoice } from '../adapters/meet-hosted/rig.js';
import { meetingClock, settle } from '../meetings/rig.js';
import { MINUTE } from '../meetings/store-rig.js';
import { slug as toSlug } from '../store/fixtures.js';
import { DESK, HOST } from '../support/calendar-double.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport } from '../support/fake-carrier-net.js';
import { fakeHostedBot, HOSTED_KEY, HOSTED_SIGNING, moved, said, signed } from '../support/fake-hosted-bot.js';
import { fakeMeetBot } from '../support/fake-meet-bot.js';
import { BRIDGE_NUMBER, callStartedBy } from '../support/fake-meeting-dial.js';
import { type FakeInstallOptions, fakeInstall, SLUG } from '../support/fake-providers.js';
import { ADDRESS } from '../wizard/google-support.js';
import { scriptedPrompter } from '../wizard/support.js';
import { type CalendarEntry, type CalendarId, fakeCalendars } from './calendars.js';

export const OTHER_SLUG = 'second-desk';
export const OTHER_DESK = 'second@example.com';
export const PHONE_ID = 'channel.phone-twilio';
export const JOINER_OF: Readonly<Record<JoinKind, string>> = {
  dial_in: PHONE_ID,
  browser: MEET_BROWSER_ID,
  hosted: MEET_HOSTED_ID,
};
export const JOIN_WAYS = ['dial_in', 'browser', 'hosted'] as const;

/** The way in of the invented meeting, by link and by number. */
export const LINK = 'https://example.zoom.us/j/81234567890?pwd=MARKER-LINK-7f3a';
export const DIGITS = '81234567890#,,,,*246810#';
export const WAY_IN_TEXT = `Join Zoom Meeting\n${LINK}\n\nOne tap mobile\n${BRIDGE_NUMBER},,${DIGITS} US\n`;

const VOICE = 'tts.test-voice';

/** A voice for the hosted bot: a short silent clip for everything, and what it was asked to say. */
function voiceAdapter() {
  const { voice, asked } = fakeVoice(4);
  const adapter = {
    descriptorVersion: 1,
    id: VOICE,
    capability: 'tts',
    title: 'Test voice',
    summary: 'Says nothing, at length.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps: [{ id: 'voice', title: 'Test voice', help: 'Nothing to choose.', fields: [] }],
    doctor: async () => [],
    create: async () => voice,
  } as AdapterDescriptor<string>;
  return { adapter, asked };
}

/** What the person types for any other secret, such as the token of a chat service. */
export const TYPED_TOKEN = 'MARKER-TYPED-TOKEN-40d9';
const TYPED: Readonly<Record<string, string>> = {
  [HOSTED_SECRETS.apiKey]: HOSTED_KEY,
  [HOSTED_SECRETS.signingSecret]: HOSTED_SIGNING,
};

/** The person at the terminal: confirms, approves, and types what the hosted service gave them. */
export const person = {
  isTerminal: true,
  confirm: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
  askSecret: async ({ name }: { name: string }) => Secret.of(TYPED[name] ?? TYPED_TOKEN),
};

/** Somebody in the meeting, whichever way the receptionist came into it. */
export interface Attendance {
  kind: JoinKind;
  /** What the receptionist said so far, as the people there heard it. */
  spoken(): string[];
  say(text: string, speaker?: string): Promise<void>;
}

export interface AcceptanceOptions extends Pick<FakeInstallOptions, 'env' | 'adapters'> {
  /** The ways in by link the receptionist has; both when not given. The phone number is always there. */
  joiners?: readonly ('browser' | 'hosted')[];
  /** False: the home is empty, and the test sets it up as a person would. */
  setUp?: boolean;
}

export async function acceptanceHome(opts: AcceptanceOptions = {}) {
  const calendars = await fakeCalendars();
  const browser = fakeMeetBot();
  const served = await browser.listen();
  const hosted = fakeHostedBot();
  const voice = voiceAdapter();
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', ((input: string | URL | Request, init?: RequestInit) => {
    const { hostname, origin } = new URL(input instanceof Request ? input.url : String(input));
    if (hostname.endsWith('.recall.ai')) return hosted.fetch(input, init);
    // The tunnel: the address outside is this machine's public listener.
    if (origin === TEST_PUBLIC_URL) return Promise.resolve(new Response(PUBLIC_PING_BODY));
    return real(input, init);
  }) as typeof fetch);

  const clock = meetingClock(Math.floor(Date.now() / MINUTE) * MINUTE);
  const h = fakeInstall({
    ...opts,
    adapters: [voice.adapter, ...(opts.adapters ?? [])],
    joinerKinds: buildJoinerKinds,
    meetingsClock: clock,
    calendarFetch: calendars.fetchImpl,
  });
  const closers: (() => Promise<void> | void)[] = [
    () => void vi.unstubAllGlobals(),
    () => calendars.close(),
    () => served.close(),
    () => h.close(),
  ];
  const close = async () => {
    for (const one of closers.splice(0).reverse()) await one();
  };

  const must = async (argv: string[], as: Parameters<typeof h.run>[1] = person) => {
    const run = await h.run(argv, as);
    if (run.err !== '' || run.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${run.err}`);
    return run;
  };
  const set = (key: string, value: string, name = SLUG) => must(['settings', 'set', name, key, value]);

  /** A person goes through `cardea settings wizard <name> calendar` and picks this one. */
  const chooseCalendar = async (id: CalendarId, name = SLUG, address = DESK) => {
    const prompter = scriptedPrompter({ ...calendars.replies(id), 'meetings.invite_address': address });
    const answered: Promise<unknown>[] = [];
    const { say } = prompter;
    prompter.say = (lines) => {
      say(lines);
      const shown = lines.find((line) => ADDRESS.test(line));
      if (shown !== undefined) answered.push(calendars.google.sayYes(shown));
    };
    const run = await must(['settings', 'wizard', name, 'calendar'], {
      isTerminal: true,
      collect: (answers, scope) =>
        collectAnswers({ registry: h.registry, prompter, answers, ...(scope === undefined ? {} : { scope }) }),
    });
    await Promise.all(answered);
    return run;
  };

  const withMeetings = async <T>(
    run: (file: Awaited<ReturnType<typeof openReceptionistFile>>) => Promise<T>,
    name = SLUG,
  ): Promise<T> => {
    const file = await openReceptionistFile(h.home, toSlug(name));
    try {
      return await run(file);
    } finally {
      await file.close();
    }
  };

  const quiet = async () => {
    for (let i = 0; i < 4; i += 1) {
      await settle(10);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const until = async (what: string, check: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 60_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`it did not happen in time: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  const meetingEvents: { name: string; event: MeetingStateEvent }[] = [];
  const conversationEvents: ConversationEvent[] = [];
  let carrier: FakeCarrier | undefined;
  let publicUrl = '';
  let operatorUrl = '';

  const setUp = async () => {
    await must(['init', '--answers', h.answersFile()]);
    // The address of an earlier `cardea start`: the hosted bot is added only where one is known.
    await must(['settings', 'install', 'set', 'public_base_url', TEST_PUBLIC_URL]);
    const second = ['--yes', '--brand', 'Second Desk', '--blurb', 'Second.', '--no-record-audio'];
    await must(['receptionist', 'add', OTHER_SLUG, ...second]);
    // Receptionists from before each meeting service had an order of its own (PANT-4311): `meetings.order` counts.
    for (const name of [SLUG, OTHER_SLUG]) {
      await withMeetings(async ({ store }) => {
        const { document } = await readSettings(store);
        const { orders: _new, ...meetings } = document.meetings ?? {};
        await writeSettings(store, { ...document, meetings });
      }, name);
    }
    const voiced = await h.services.setAdapter(
      h.home,
      { slug: toSlug(SLUG), capability: 'tts', adapter: VOICE },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    if (!voiced.ok) throw new Error(voiced.reason);
    const wanted = opts.joiners ?? ['browser', 'hosted'];
    if (wanted.includes('browser')) {
      const file = join(h.scratch, 'browser-bot.json');
      writeFileSync(file, JSON.stringify({ loopback_url: served.url }));
      for (const name of [SLUG, OTHER_SLUG]) {
        await must(['meetings', 'joiners', 'add', name, MEET_BROWSER_ID, '--settings', file]);
      }
    }
    if (wanted.includes('hosted')) await must(['meetings', 'joiners', 'add', SLUG, MEET_HOSTED_ID]);
    await set('meetings.dial_in.settle_seconds', '1');
    await set('meetings.trusted_organisers.add', HOST);
    // The headline screens the meeting as a call, so that it ends in a message (PANT-2716).
    await set('meetings.stance', 'screen');
  };
  try {
    if (opts.setUp !== false) await setUp();
  } catch (error) {
    await close();
    throw error;
  }

  const api = async (name: string, input: Record<string, unknown>) => {
    const response = await fetch(`${operatorUrl}/api/v1/operations/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readOperatorToken(h.home).reveal()}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the operation it called.
    return { status: response.status, body: (await response.json()) as any };
  };

  /** The other end of the call the receptionist placed: the bridge picks up and the line is open. */
  async function overThePhone(from: number): Promise<Attendance> {
    await until('the carrier was asked to call', () => h.twilio.calls('call.create').length > from);
    const line = callStartedBy(carrier as FakeCarrier, h.twilio.calls('call.create')[from]);
    const relay = await line.pickUp();
    // As a carrier does once the last line was said: it asks what is next, hangs up and reports it.
    void until('the line was let go', () => relay.sent.some(({ type }) => type === 'end'))
      .then(() => line.call?.sessionEnded())
      .then(() => line.status('completed'))
      .catch(() => {});
    return { kind: 'dial_in', spoken: () => relay.spoken(), say: async (text) => relay.say(text) };
  }

  async function withTheBrowser(from: number, before: number): Promise<Attendance> {
    const joins = () => browser.calls.filter(({ tool }) => tool === 'join_meeting').length;
    await until('the browser bot was asked to join', () => joins() > from);
    let at = 0;
    return {
      kind: 'browser',
      spoken: () => browser.spoken.slice(before),
      async say(text, speaker = 'Example Person') {
        at += 5;
        browser.hear([{ text, start: at, end: at + 2, speaker, role: 'participant' }]);
      },
    };
  }

  async function withTheHostedBot(from: number, before: number): Promise<Attendance> {
    await until('the hosted bot was asked to join', () => hosted.bots.length > from);
    const bot = hosted.bots[from] as (typeof hosted.bots)[number];
    const [endpoint] = (bot.body.recording_config as { realtime_endpoints: { url: string }[] }).realtime_endpoints;
    const deliver = async (payload: unknown) => {
      const event = signed(payload, { at: Math.floor(Date.now() / 1000) });
      const answer = await real(String(endpoint?.url).replace(TEST_PUBLIC_URL, publicUrl), {
        method: 'POST',
        headers: { ...(event.headers as Record<string, string>), 'content-type': 'application/json' },
        body: new Uint8Array(event.rawBody as Buffer),
      });
      if (answer.status !== 204) throw new Error(`the hosted bot's event was refused: ${answer.status}`);
    };
    // This fixture has one guest. Admit them through the signed event path
    // before expecting the bot to greet them.
    await until(
      'the hosted bot was admitted',
      () =>
        meetingEvents.filter(({ event }) => event.data.state === 'in_meeting' && event.data.joinerId === MEET_HOSTED_ID)
          .length > from,
    );
    await deliver(moved(bot.id, { id: 7, name: 'Example Person' }, true));
    // The first guest into an empty room is given a moment to arrive before it greets them (PANT-4924).
    await until('the hosted bot greeted the room', () => {
      clock.elapse(200);
      return voice.asked.length > before;
    });
    let at = 0;
    return {
      kind: 'hosted',
      spoken: () => voice.asked.slice(before).map(({ text }) => text),
      async say(text, speaker = 'Example Person') {
        at += 5;
        await deliver(said(bot.id, { id: 7, name: speaker }, text, at));
      },
    };
  }

  /** How often each way in was tried so far. */
  const tried = () => ({
    dial_in: h.twilio.calls('call.create').length,
    browser: browser.calls.filter(({ tool }) => tool === 'join_meeting').length,
    hosted: hosted.bots.length,
  });

  /** Where everything stands; a meeting is followed from here. */
  const mark = () => ({ ...tried(), browserSaid: browser.spoken.length, hostedSaid: voice.asked.length });

  return Object.assign(h, {
    calendars,
    browser,
    hosted,
    /** The call that was placed as the so-manieth, before the bridge did anything about it. */
    callPlaced: async (nth: number) => {
      await until('the carrier was asked to call', () => h.twilio.calls('call.create').length > nth);
      return callStartedBy(carrier as FakeCarrier, h.twilio.calls('call.create')[nth]);
    },
    clock,
    must,
    set,
    chooseCalendar,
    withMeetings,
    quiet,
    until,
    api,
    tried,
    mark,
    conversationEvents,
    meetingEvents,
    bearer: () => readOperatorToken(h.home).reveal(),
    operatorUrl: () => operatorUrl,
    /** A moment so many minutes from now, by the clock of the meetings. */
    in: (minutes: number) => clock.now() + minutes * MINUTE,
    published: (name = SLUG) =>
      meetingEvents.filter((one) => one.name === name).map(({ event }) => [event.data.state, event.data.reason]),
    states: (name = SLUG) =>
      withMeetings(
        async ({ store }) => (await createMeetingStore(store).list(50)).map(({ state, reason }) => [state, reason]),
        name,
      ),
    /** `cardea start`, and the test beside it. */
    async open() {
      await must(['start']);
      return this.follow();
    },
    /** Follows the service that was started last: its events, and the carrier behind its number. */
    async follow() {
      const service = h.started.at(-1);
      if (service?.publicUrl === undefined) throw new Error('the service has no public listener');
      operatorUrl = service.operatorUrl as string;
      publicUrl = service.publicUrl;
      const voiceUrl = String(h.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
      const transport = loopbackTransport(publicUrl);
      closers.push(() => transport.close());
      carrier = new FakeCarrier({
        transport,
        routeId: voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length),
      });
      for (const name of [SLUG, OTHER_SLUG]) {
        service.events.bus.subscribeMeetings({ scopeId: name }, (event) => void meetingEvents.push({ name, event }));
        service.events.bus.subscribe({ scopeId: name }, (event) => void conversationEvents.push(event));
      }
      await quiet();
      return service;
    },
    /** Time goes by for the meetings; the loop has looked at the last moment of it when this resolves. */
    async pass(ms: number) {
      clock.elapse(Math.max(0, ms - 5_000));
      await quiet();
      clock.elapse(Math.min(ms, 5_000));
      await quiet();
    },
    /** The meeting, once the receptionist came in this way; `from` is what `mark()` said before. */
    attend(kind: JoinKind, from: ReturnType<typeof mark>): Promise<Attendance> {
      if (kind === 'dial_in') return overThePhone(from.dial_in);
      if (kind === 'browser') return withTheBrowser(from.browser, from.browserSaid);
      return withTheHostedBot(from.hosted, from.hostedSaid);
    },
    /** Waits for the next thing the receptionist says after `count` of them, and returns it. */
    async hears(meeting: Attendance, count: number): Promise<string> {
      await until(`line ${count + 1} of the receptionist`, () => meeting.spoken().length > count);
      return meeting.spoken()[count] as string;
    },
    close,
  });
}
export type AcceptanceHome = Awaited<ReturnType<typeof acceptanceHome>>;

/** What the model answers in the headline run: one question, then the message is taken. */
export const HEADLINE_MODEL = [
  { say: 'Thank you. What should I pass on?', action: null },
  {
    say: 'I will pass that on.',
    action: { type: 'take_message' as const, message: { callerName: 'Riley Sample', note: 'The proofs are ready.' } },
  },
];

/** An invitation of the trusted organiser with every way in. */
export const invitation = (start: number, change: Partial<CalendarEntry> = {}): CalendarEntry => ({
  uid: 'event-0001@example.com',
  start,
  title: 'Example planning',
  location: LINK,
  description: WAY_IN_TEXT,
  ...change,
});

/**
 * The headline from the invitation to the record, through the way in that is expected to take it: nobody
 * does anything at the terminal. Returns the meeting as the people there heard it.
 */
export async function headline(h: AcceptanceHome, calendar: CalendarId, kind: JoinKind, entry?: CalendarEntry) {
  h.script(HEADLINE_MODEL);
  const before = h.mark();
  h.calendars.serve(calendar, [entry ?? invitation(h.in(6))]);
  await h.pass(5 * MINUTE);
  expect((await h.states())[0]).toEqual(['scheduled', 'trusted_organiser']);
  expect(h.mark()).toEqual(before);
  await h.pass(45_000);
  return throughTheMeeting(h, await h.attend(kind, before));
}

/** The people in the meeting say what they came for; the receptionist takes the message and leaves. */
export async function throughTheMeeting(h: AcceptanceHome, meeting: Attendance): Promise<Attendance> {
  const opening = await h.hears(meeting, 0);
  expect(opening).toMatch(/Hello, this is /);
  expect(opening).toContain('Example Studio');
  await meeting.say('Hello, this is Riley Sample.');
  expect(await h.hears(meeting, 1)).toBe('Thank you. What should I pass on?');
  await meeting.say('The proofs are ready.');
  await h.until('the meeting is over', async () => (await h.states())[0]?.[0] === 'ended');
  return meeting;
}
