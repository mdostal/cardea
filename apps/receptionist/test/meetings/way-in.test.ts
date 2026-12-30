// PANT-4299 (s45-shown): what the operator reads of the way into one meeting. Invented links and fictional numbers only.
import { describe, expect, it } from 'vitest';
import type { JoinerKinds } from '../../src/meetings/joiners.js';
import { type WayInFacts, wayInOf } from '../../src/meetings/way-in.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { settingsDocument } from '../../src/settings/schema.js';

const KINDS: Readonly<Record<string, ReturnType<JoinerKinds>>> = {
  'channel.test-browser': 'browser',
  'channel.test-feed': 'feed',
  'channel.test-phone': 'dial_in',
  'meeting_transcript.test': 'afterwards',
};
const LINK = 'https://example.zoom.us/j/00000000000';
const DIAL_IN = { e164: '+14155550100', digits: '0000#' };

interface Given {
  order?: string[];
  joiners?: string[];
  phone?: boolean;
  allowed?: boolean;
  target?: WayInFacts['target'];
  meeting?: Partial<WayInFacts['meeting']>;
  onlyNotes?: boolean;
  tries?: [string, string][];
}

function wayIn({ order = ['browser', 'dial_in'], joiners = [], phone = false, allowed = true, ...given }: Given) {
  const target = given.target ?? { link: LINK };
  const settings = { numberE164: '+14155550199' };
  const document = settingsDocument.parse({
    ...defaultSettings(),
    adapters: { ...defaultSettings().adapters, channel: phone ? { id: 'channel.test-phone', settings } : null },
    meetings: {
      orders: { zoom: order },
      joiners: joiners.map((id) => ({ id, settings: {} })),
      dial_in: { allowed },
    },
  });
  const number = target.dialIn !== undefined;
  return wayInOf({
    document,
    kinds: (id) => KINDS[id],
    meeting: {
      platform: 'zoom',
      state: 'scheduled',
      reason: null,
      wayIn: target.link ? (number ? 'both' : 'link') : number ? 'dial_in' : 'none',
      joinerId: null,
      ...given.meeting,
    },
    target,
    onlyNotes: given.onlyNotes ?? false,
    tries: (given.tries ?? []).map(([way, came]) => ({ way, came, at: '2026-01-01T00:00:00Z' })),
  });
}

describe('the way into a planned meeting', () => {
  it('is the first of the order that can be used, with what it can do and why none before it is', () => {
    const both = { link: LINK, dialIn: DIAL_IN };
    expect(wayIn({ joiners: ['channel.test-browser'], phone: true, target: both })).toMatchObject({
      way: 'browser',
      hears: true,
      speaks: true,
      names: true,
      passed: [],
      helps: [],
    });
    expect(wayIn({ phone: true, target: both })).toMatchObject({
      way: 'dial_in',
      speaks: true,
      names: false,
      passed: [{ way: 'browser', says: 'nothing is set up for it' }],
    });
  });

  it('a way that only listens is used only where notes are taken', () => {
    const given = { order: ['feed', 'browser'], joiners: ['channel.test-feed', 'channel.test-browser'] };
    expect(wayIn(given)).toMatchObject({
      way: 'browser',
      passed: [{ way: 'feed', says: expect.stringContaining('only listens') }],
    });
    expect(wayIn({ ...given, onlyNotes: true })).toMatchObject({ way: 'feed', speaks: false });
  });

  it("the service's transcript is no way in, and is said only where nothing goes in", () => {
    const order = ['browser', 'afterwards'];
    const joiners = ['meeting_transcript.test', 'channel.test-browser'];
    expect(wayIn({ order, joiners })).toMatchObject({ way: 'browser', passed: [] });
    const only = wayIn({ order, joiners: ['meeting_transcript.test'] });
    expect(only).toMatchObject({ way: 'afterwards', hears: false, speaks: false, names: true });
    expect(only.helps.join()).toContain('Start a meeting');
  });
});

describe('no way in', () => {
  it.each([
    ['no number', { phone: true }, 'an invitation with a phone number: it can call that'],
    ['no number and no line', {}, 'a phone line that may call it'],
    ['calling is off', { phone: true, allowed: false, target: { dialIn: DIAL_IN } }, 'Allow it to call'],
    [
      'a number of another country',
      { phone: true, target: { dialIn: { ...DIAL_IN, e164: '+442079460000' } } },
      'meetings.dial_in.allowed_countries',
    ],
    ['a number and no line', { target: { dialIn: DIAL_IN } }, 'with a phone line of its own'],
  ] as [string, Given, string][])('says what would give one: %s', (_name, given, help) => {
    const none = wayIn(given);
    expect(none).toMatchObject({ way: null, hears: false, speaks: false, names: false });
    expect(none.helps.join('\n')).toContain(help);
    expect(none.helps.at(-1)).toContain('Start a meeting');
    expect(JSON.stringify(none)).not.toContain('4155550');
  });
});

describe('the way it is in by', () => {
  it('is the one it took, after what came of the ones before', () => {
    const meeting = { state: 'in_meeting', joinerId: 'channel.test-phone' } as const;
    const tries: Given['tries'] = [
      ['channel.test-browser', 'waiting'],
      ['channel.test-browser', 'waited_out'],
      ['channel.test-phone', 'joined'],
    ];
    expect(wayIn({ meeting, tries })).toMatchObject({
      way: 'dial_in',
      atDoor: false,
      passed: [{ way: 'browser', says: 'nobody let it in in time' }],
    });
  });

  it('says that the organiser has to let it in while it is at the door', () => {
    const meeting = { state: 'joining', joinerId: 'channel.test-browser' } as const;
    const door = wayIn({ meeting, tries: [['channel.test-browser', 'waiting']] });
    expect(door.atDoor).toBe(true);
    expect(door.says).toContain('has to let it in');
  });
});
