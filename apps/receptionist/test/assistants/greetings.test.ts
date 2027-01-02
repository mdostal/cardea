// PANT-3657: the greetings of an assistant. What a line may say, which lines a role uses, and the pick that is made
// once for a call and never gives the same caller the same greeting twice running. Invented names only.
import { describe, expect, it } from 'vitest';
import {
  type GreetingCall,
  greetingForCall,
  greetingForMeeting,
  keptGreeting,
} from '../../src/assistants/greeting-picks.js';
import {
  GREETING_KINDS,
  type GreetingKind,
  type GreetingSetting,
  type Greetings,
  type GreetingUse,
  greetingProblem,
  greetingsProblem,
  greetingsSchema,
  pickGreeting,
  possibleGreetings,
  storedGreetings,
} from '../../src/assistants/greetings.js';
import { seededRandom } from '../../src/assistants/model.js';
import { OPEN_PICK_MS, removeAssistant, writeAssistant, writeGreetings } from '../../src/assistants/store.js';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { type ReceptionistStore, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { callWithMessage } from '../calls-store/fixtures.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';

const line = (kind: GreetingKind, text: string, on = true, use: GreetingUse = 'phone') => ({ kind, text, on, use });
const LIST: Greetings = {
  lines: [
    line('hello', 'Hi, {name} here.'),
    line('hello', 'Hey, it is {name} at {answers_for}.'),
    line('extra', 'Lovely to hear a voice.'),
    line('asks_who', 'Who am I speaking with?'),
    line('asks_who', 'And you are?'),
    line('offers_help', 'What do you need?'),
  ],
  off: [],
};
const TO: GreetingSetting = { audience: 'outside', receptionistName: 'Example Studio', assistantName: 'Ada' };

describe('what a line may say', () => {
  it.each([
    ['hello', 'Hello there.', /no \{name\}/],
    ['hello', 'Hi, {name} here for {company}.', /placeholder/],
    ['hello', 'Hi, {name} here, your assistant.', /assistant/],
    ['hello', 'Hi, this is {name}, an AI.', /assistant/],
    ['hello', '{name} here, the virtual receptionist.', /assistant/],
    ['hello', 'This is {name}, the automated line.', /assistant/],
    ['hello', 'Hi, {name} here, the voice agent.', /assistant/],
    ['hello', 'Hallo, {name} hier, Ihre Assistentin.', /assistant/],
    ['extra', 'I am a real person.', /person/],
    ['offers_help', "What do you need? I'll fix it.", /promises/],
    ['extra', 'We will call you back in a minute.', /promises/],
    ['extra', 'x'.repeat(221), /longer/],
    ['extra', '', /empty/],
  ] as const)('refuses %s "%s"', (kind, text, why) => {
    expect(greetingProblem(kind, text)).toMatch(why);
  });

  it.each([
    ['hello', 'Bonjour, {name} à votre écoute.'],
    ['hello', '{name}, {answers_for}, hello!'],
    ['extra', "The coffee machine is broken, so I'll be honest: it is a slow morning."],
    ['asks_who', 'Who is this, and what is it about?'],
    ['offers_help', 'What are we working on?'],
  ] as const)('takes %s "%s"', (kind, text) => {
    expect(greetingProblem(kind, text)).toBeNull();
  });

  it('names the line by its place, never by its words', () => {
    const said = greetingsProblem([line('extra', 'Fine day.'), line('hello', 'Zebra says hello.')]);
    expect(said).toContain('Line 2 (hello)');
    expect(said).not.toContain('Zebra');
    expect(greetingsProblem([line('extra', 'Fine day.'), line('extra', 'fine day.')])).toMatch(/twice/);
    expect(greetingsProblem(Array.from({ length: 13 }, (_, i) => line('extra', `Fine day number ${i}.`)))).toMatch(
      /At most 12/,
    );
    expect(greetingsProblem(LIST.lines)).toBeUndefined();
  });

  it('puts a line on one line and orders the kinds that are off', () => {
    const parsed = greetingsSchema.parse({
      lines: [{ kind: 'extra', text: ' Fine\n day.\u202E ' }],
      off: ['offers_help', 'hello', 'hello'],
    });
    expect(parsed).toEqual({ lines: [line('extra', 'Fine day.')], off: ['hello', 'offers_help'] });
  });

  it('never says a stored line that this build refuses', () => {
    const stored = storedGreetings(
      JSON.stringify({
        lines: [line('hello', 'Hi, {name}, your assistant.'), { ...line('hello', 'x'), kind: 'song' }],
      }),
    );
    expect(stored?.lines).toHaveLength(1);
    expect(possibleGreetings(stored as Greetings, TO)).toEqual([]);
  });
});

describe('the pick', () => {
  it('asks who is calling for people outside and offers help to the team', () => {
    const outside = possibleGreetings(LIST, TO).map((one) => one.parts.question);
    const inside = possibleGreetings(LIST, { ...TO, audience: 'inside' }).map((one) => one.parts.question);
    expect(new Set(outside)).toEqual(new Set(['Who am I speaking with?', 'And you are?']));
    expect(new Set(inside)).toEqual(new Set(['What do you need?']));
  });

  it('never says what is switched off, line or kind, and gives none without a hello', () => {
    const said = (list: Greetings) => possibleGreetings(list, TO).map((one) => one.line);
    const without = (text: string): Greetings => ({
      ...LIST,
      lines: LIST.lines.map((one) => (one.text === text ? { ...one, on: false } : one)),
    });
    for (const one of said(without('And you are?'))) expect(one).not.toContain('And you are?');
    for (const one of said({ ...LIST, off: ['extra'] })) expect(one).not.toContain('Lovely');
    for (const one of said({ ...LIST, off: ['asks_who'] })) expect(one).not.toMatch(/\?/);
    expect(pickGreeting({ ...LIST, off: ['hello'] }, TO)).toBeUndefined();
    expect(pickGreeting({ lines: [], off: [] }, TO)).toBeUndefined();
  });

  it('is never the last one while there is another, and stays within the length', () => {
    const random = seededRandom(3657);
    let last = pickGreeting(LIST, TO, { random });
    for (let i = 0; i < 200; i += 1) {
      const next = pickGreeting(LIST, TO, { last: last?.parts, random });
      expect(next?.line).not.toBe(last?.line);
      last = next;
    }
    const long: Greetings = {
      lines: [line('hello', `{name} ${'a'.repeat(150)}`), line('extra', 'b'.repeat(100)), line('asks_who', 'Who?')],
      off: [],
    };
    expect(possibleGreetings(long, TO).map((one) => one.parts.extra)).toEqual([null]);
    // One of each: the extra comes and goes, so two calls still differ.
    const few: Greetings = {
      lines: [line('hello', 'Hi, {name} here.'), line('extra', 'Good day.'), line('asks_who', 'Who is this?')],
      off: [],
    };
    const first = pickGreeting(few, TO);
    expect(pickGreeting(few, TO, { last: first?.parts })?.line).not.toBe(first?.line);
    expect(GREETING_KINDS).toHaveLength(4);
  });
});

/** The role's own database, where each caller's pick is kept. */
async function withPicks(use: (h: SettingsHome, picks: ReceptionistStore) => Promise<void>): Promise<void> {
  const h = await settingsHome();
  await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
  await writeGreetings(h.home, 'ada', LIST);
  const registry = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, registry);
  try {
    await use(h, await stores.get(slug('studio')));
  } finally {
    await stores.closeAll();
    await registry.close();
  }
}

const NOW = Date.UTC(2026, 0, 5, 9);

describe('the pick kept for a call', () => {
  it('is one for the call, read by everything else, and another for the next call', async () => {
    await withPicks(async (h, picks) => {
      const call = (now: number): GreetingCall => ({ kept: { picks, contactId: 'c1' }, now });
      // Not picked yet: nobody but the desk that answers makes one.
      expect(await keptGreeting(picks, 'c1', NOW)).toBeUndefined();
      const first = await greetingForCall(h.home, 'ada', TO, call(NOW));
      expect(first).toBeDefined();
      expect(await keptGreeting(picks, 'c1', NOW)).toBe(first?.line);
      // Two calls at once from one number share it.
      const both = await Promise.all([1, 2].map(() => greetingForCall(h.home, 'ada', TO, call(NOW + 10))));
      expect(both.map((one) => one?.line)).toEqual([first?.line, first?.line]);

      const recorded = callWithMessage(1, { contactId: 'c1' });
      await recordCall(picks, { ...recorded, facts: { ...recorded.facts, greetedContact: 'c1' } });
      // The other call at that moment still finds what it was answered with.
      expect(await keptGreeting(picks, 'c1', NOW + 70_000)).toBe(first?.line);
      const second = await greetingForCall(h.home, 'ada', TO, call(NOW + 80_000));
      expect(second?.line).not.toBe(first?.line);
    });
  });

  it('stays open for six hours when the call was never recorded', async () => {
    await withPicks(async (h, picks) => {
      const at = (now: number) => greetingForCall(h.home, 'ada', TO, { kept: { picks, contactId: 'c1' }, now });
      const first = await at(NOW);
      expect((await at(NOW + OPEN_PICK_MS - 1))?.line).toBe(first?.line);
      const later = await at(NOW + OPEN_PICK_MS);
      expect(later?.line).not.toBe(first?.line);
      expect(await keptGreeting(picks, 'c1', NOW + 2 * OPEN_PICK_MS)).toBeUndefined();
    });
  });

  it('is not kept once its line is switched off, and goes when nothing is on', async () => {
    await withPicks(async (h, picks) => {
      const at = () => greetingForCall(h.home, 'ada', TO, { kept: { picks, contactId: 'c1' }, now: NOW });
      const first = await at();
      await writeGreetings(h.home, 'ada', {
        ...LIST,
        lines: LIST.lines.map((one) => (one.text === first?.parts.hello ? { ...one, on: false } : one)),
      });
      expect((await at())?.parts.hello).not.toBe(first?.parts.hello);
      await writeGreetings(h.home, 'ada', { ...LIST, off: ['hello'] });
      expect(await at()).toBeUndefined();
      expect(await keptGreeting(picks, 'c1', NOW)).toBeUndefined();
    });
  });

  it('is kept nowhere for a trial, and the list goes with its assistant', async () => {
    await withPicks(async (h, picks) => {
      expect(await greetingForCall(h.home, 'ada', TO)).toBeDefined();
      expect(await picks.all('select * from greeting_picks')).toEqual([]);
      await removeAssistant(h.home, 'ada');
      await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
      expect(await greetingForCall(h.home, 'ada', TO)).toBeUndefined();
    });
  });
});

// PANT-3754: a meeting heard the phone greetings ("I ran to this phone"). One assistant, one list: a phone call hears
// only its phone lines, a meeting only its meeting lines, and a line written before there was a choice is a phone one.
describe('a meeting and a phone call with the same assistant', () => {
  const MIXED: Greetings = {
    lines: [
      line('hello', 'Hi, {name} here, I ran to this phone.'),
      line('hello', 'Hello everyone, {name} here.', true, 'meeting'),
      line('hello', 'Good day, {name} speaking.', true, 'both'),
      line('extra', 'Lovely to hear a voice.'),
      line('extra', 'Glad to be in the room.', true, 'meeting'),
      line('asks_who', 'Who am I speaking with?'),
      line('offers_help', 'What are we building?'),
    ],
    off: [],
  };
  const NAMES = { receptionistName: 'Example Studio', assistantName: 'Ada' };
  const heard = (place?: 'phone' | 'meeting') =>
    possibleGreetings(MIXED, { ...TO, ...(place ? { place } : {}) }).map((one) => one.line);

  it('gives each place only its own lines and the ones for both', () => {
    const phone = heard('phone');
    expect(heard()).toEqual(phone);
    expect(phone.length).toBeGreaterThan(0);
    for (const one of phone) expect(one).not.toMatch(/everyone|in the room/);
    const meeting = heard('meeting');
    expect(meeting.length).toBeGreaterThan(0);
    for (const one of meeting) expect(one).not.toMatch(/phone|hear a voice|speaking with/);
    expect(meeting.some((one) => one.startsWith('Good day, Ada'))).toBe(true);
    expect(phone.some((one) => one.startsWith('Good day, Ada'))).toBe(true);
  });

  it('picks from the meeting lines in a meeting, and none when there is no meeting hello', async () => {
    await withPicks(async (h, picks) => {
      await writeGreetings(h.home, 'ada', MIXED);
      const kept = { kept: { picks, contactId: 'c1' }, now: NOW };
      const call = await greetingForCall(h.home, 'ada', TO, kept);
      const meeting = await greetingForMeeting(h.home, 'ada', undefined, NAMES, { random: seededRandom(1) });
      expect(call?.line).not.toMatch(/everyone/);
      expect(meeting?.parts.hello).toMatch(/^(Hello everyone|Good day), \{name\}/);
      expect(meeting?.line).not.toMatch(/phone|hear a voice/);
      // The phone pick of the same caller is never carried into a meeting.
      const inMeeting = await greetingForCall(h.home, 'ada', { ...TO, place: 'meeting' }, kept);
      expect(inMeeting?.line).not.toMatch(/phone/);

      // Only phone lines: the meeting says its own opening line instead.
      await writeGreetings(h.home, 'ada', { ...MIXED, lines: MIXED.lines.filter((one) => one.use === 'phone') });
      expect(await greetingForMeeting(h.home, 'ada', undefined, NAMES, {})).toBeUndefined();
      expect(await greetingForCall(h.home, 'ada', TO)).toBeDefined();
    });
  });

  it('reads a line stored before there was a choice as a phone one', () => {
    const stored = storedGreetings(JSON.stringify({ lines: [{ kind: 'hello', text: 'Hi, {name} here.', on: true }] }));
    expect(stored?.lines).toEqual([line('hello', 'Hi, {name} here.')]);
    expect(possibleGreetings(stored as Greetings, { ...TO, place: 'meeting' })).toEqual([]);
    expect(greetingsSchema.parse({ lines: [{ kind: 'extra', text: 'Fine day.' }], off: [] }).lines[0]?.use).toBe(
      'phone',
    );
  });
});
