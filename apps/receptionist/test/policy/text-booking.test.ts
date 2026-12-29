// S13.6 (PANT-2941): booking runs on a typed channel as on a call, and the calendar policy decides which of
// the provider's free times may be offered. The receptionist is built as `cardea start` builds it; only the
// model, the provider and the clock are fakes.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type ContactRef,
  firstNumberLimits,
  type LlmAdapter,
  type LlmRequest,
  type TurnDecision,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { storedSettings } from '../../src/cli/services.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import type { BusyResult, CalendarReader } from '../../src/contracts/calendar.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { createBookingServices } from '../../src/core/booking.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { partyTurn } from '../calls/support.js';
import { channelsHome } from '../channels/harness.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { runTurn } from '../support/record-events.js';
import { exampleYaml, TIER_LEVELS } from './support.js';

// Monday 14 Dec 2026, 09:00 in Chicago.
const NOW = Date.parse('2026-12-14T15:00:00.000Z');
/** Tue 15 Dec 07:00 CT: inside the weekday morning block. */
const IN_BLOCK = '2026-12-15T13:00:00.000Z';
/** Tue 15 Dec 14:00 CT. */
const AFTERNOON = '2026-12-15T20:00:00.000Z';
const SENDER: ContactRef = { contactId: 'ct_eeeeeeeeeeeeeeeeeeeeeeee', assurance: 'claimed' };

/** `offer`: the reply says the first offered time, so the caller has heard it before a pick (PANT-3423). */
type Step = { says: string; note?: Record<string, string>; pick?: boolean; offer?: boolean };

/** The first time the notice in the latest prompt offers, as `- slot-1: Tuesday, December 15 at 8:00 PM`. */
const firstOffer = (prompt: string | undefined): string | undefined => /- slot-1: ([^\\\n"]+)/.exec(prompt ?? '')?.[1];

async function receptionist(opts: {
  kind: 'message' | 'live';
  policy: boolean;
  slots: string[];
  /** A fake calendar that answers these busy times; without it the receptionist has no calendar. */
  busy?: BusyResult;
}) {
  const server = await fakeCalcomBooking(opts.slots);
  onCleanup(() => server.close());
  let fetched = 0;
  /** With a policy, the free times are ready only after the calendar's busy times were read. */
  let calendarRead = 0;
  /** The calendars the busy times were asked for. */
  const busyAsked: (readonly string[] | undefined)[] = [];
  const busy = opts.busy;
  const calendar: Partial<CalendarReader> | undefined =
    busy === undefined
      ? undefined
      : {
          busy: async (_window, _signal, options) => {
            busyAsked.push(options?.calendars);
            return busy;
          },
        };
  const given = calcomBookingAdapter(server);
  const adapter: BookingAdapter = {
    ...given,
    slots: async (...args: Parameters<BookingAdapter['slots']>) => {
      try {
        return await given.slots(...args);
      } finally {
        fetched += 1;
      }
    },
  };
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  for (const [key, value] of Object.entries({
    'recording.audio_default': 'false',
    'booking.mode': 'hold',
    'booking.event_type': '101',
  })) {
    const set = await h.run(['settings', 'set', 'studio', key, value], h.person);
    if (set.err !== '') throw new Error(set.err);
  }
  if (opts.policy) {
    const sys = await openSystemStore(h.home);
    try {
      await sys.setInstallSetting('knowledge_levels', JSON.stringify(TIER_LEVELS), { surface: 'cli' });
    } finally {
      await sys.close();
    }
    const file = join(dirname(h.home), 'policy.yaml');
    writeFileSync(file, exampleYaml());
    expect((await h.run(['policy', 'import', 'studio', '--file', file], h.person)).code).toBe(0);
  }
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const runtime = {
    ...opened,
    resolver: {
      ...opened.resolver,
      get: async (name: string, capability: string) => {
        if (capability === 'booking') return { ok: true, instance: adapter };
        if (capability === 'calendar' && calendar !== undefined) {
          calendarRead += 1;
          return { ok: true, instance: calendar };
        }
        try {
          return await opened.resolver.get(name as never, capability as never);
        } finally {
          if (capability === 'calendar') calendarRead += 1;
        }
      },
    },
  } as unknown as HomeRuntime;
  let decide: () => TurnDecision = () => ({ say: 'Yes?', action: null, facts: {} });
  const prompts: string[] = [];
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      prompts.push(JSON.stringify(req.input));
      const after = [{ summary: 'They wrote.' }, { changes: [] }].find((one) => req.schema.safeParse(one).success);
      const decided = decide();
      // With sellers heard out (PANT-3540) the turn asks what the caller brings instead.
      const turn = [
        { ...decided, pitch: false },
        { ...decided, brings: 'work' },
      ].find((one) => req.schema.safeParse(one).success);
      const value = req.schema.parse(after ?? turn ?? { ...decided, pitch: false });
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'test' };
    },
  };
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime,
    registry: h.mechanism.registry,
    settings: storedSettings,
    path: { channelId: 'channel.test-chat', channelKind: opts.kind, runtimeId: 'test', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock: { now: () => NOW },
    llm,
    warn: () => {},
  });
  onCleanup(() => app.close());
  const services = createBookingServices({ open: () => ({ ...runtime, close: async () => {} }) as never });

  return {
    prompts,
    busyAsked,
    list: () => services.list(h.home, 'studio'),
    /** A typed conversation as the text runner begins it: `message_only`. */
    async converse(steps: readonly Step[], stated?: Readonly<Record<string, string>>): Promise<string[]> {
      const live = await app.host.begin({
        channelSessionRef: 'thread-1#1',
        contact: SENDER,
        mode: 'message_only',
        ...(stated === undefined ? {} : { stated }),
      });
      const ready = () => fetched > 0 && (!opts.policy || calendarRead > 0);
      for (const until = Date.now() + 20_000; !ready() && Date.now() < until; ) {
        await new Promise((done) => setTimeout(done, 10));
      }
      await new Promise((done) => setTimeout(done, 50));
      const said: string[] = [];
      for (const step of steps) {
        decide = () => {
          const offered = step.offer ? firstOffer(prompts.at(-1)) : undefined;
          return {
            say: offered === undefined ? 'One moment.' : `I have ${offered}. Does that suit you?`,
            action: step.pick ? { type: 'select', optionId: 'slot-1' } : null,
            facts: { ...step.note },
          };
        };
        const events = await runTurn(live.handler, partyTurn(live.sessionId, SENDER, step.says));
        said.push(
          events
            .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join(''),
        );
      }
      await live.finish({ by: 'caller_hung_up' });
      return said;
    },
  };
}

const WHO: Step = {
  says: 'This is Alex Example from Example Retail. Could we set up a meeting?',
  note: { name: 'Alex Example', company: 'Example Retail' },
  offer: true,
};
const PICK: Step = { says: 'The first one, please.', pick: true };
const NO_ADDRESS: Step = { says: 'I would rather not give an address.', pick: true };

describe('S13.6 booking on a typed channel', () => {
  it('a text session that asks for a meeting runs the booking flow as on a call', async () => {
    const r = await receptionist({ kind: 'message', policy: false, slots: [AFTERNOON, '2026-12-16T20:00:00.000Z'] });
    const said = await r.converse([WHO, PICK, NO_ADDRESS]);
    // The free times were offered to the model, and the pick became a request for the operator.
    expect(r.prompts.some((p) => p.includes('slot-1'))).toBe(true);
    expect(said[1]).toContain('What email address should I use');
    expect(said[2]).toContain('I have requested');
    expect((await r.list()).map(({ state, slotStart }) => [state, slotStart])).toEqual([['requested', AFTERNOON]]);
  });

  it('the calendar policy keeps a provider’s free time inside a hard block from being offered', async () => {
    const r = await receptionist({ kind: 'message', policy: true, slots: [IN_BLOCK, AFTERNOON] });
    await r.converse([WHO, PICK, NO_ADDRESS]);
    expect((await r.list()).map(({ slotStart }) => slotStart)).toEqual([AFTERNOON]);
  });

  it('a busy time on the calendar keeps that free time from being offered; the policy’s busy calendars are asked', async () => {
    const LATER = '2026-12-16T20:00:00.000Z';
    const r = await receptionist({
      kind: 'message',
      policy: true,
      slots: [AFTERNOON, LATER],
      busy: { intervals: [{ start: '2026-12-15T19:30:00.000Z', end: '2026-12-15T20:30:00.000Z' }], complete: true },
    });
    await r.converse([WHO, PICK, NO_ADDRESS]);
    expect(r.busyAsked).toEqual([['studio-team@example.com']]);
    expect((await r.list()).map(({ slotStart }) => slotStart)).toEqual([LATER]);
  });

  it('a calendar that could not be read in full offers no time at all', async () => {
    const r = await receptionist({
      kind: 'message',
      policy: true,
      slots: [AFTERNOON],
      busy: { intervals: [], complete: false },
    });
    await r.converse([WHO, PICK, NO_ADDRESS]);
    expect(r.prompts.some((p) => p.includes('slot-1'))).toBe(false);
    expect(await r.list()).toEqual([]);
  });

  it('a caller nobody could be reached for picks a time, and is not asked again who they are (PANT-3738)', async () => {
    const r = await receptionist({ kind: 'live', policy: false, slots: [AFTERNOON] });
    await r.converse([{ says: WHO.says, offer: true }, PICK, NO_ADDRESS], { ...WHO.note, unasked: 'Not a question.' });
    expect(r.prompts.filter((p) => p.includes('Stated by the caller earlier on this call')).length).toBeGreaterThan(1);
    expect(r.prompts.some((p) => p.includes('Not a question.'))).toBe(false);
    expect(await r.list()).toHaveLength(1);
  });
});
