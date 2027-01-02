// J3.33: the meeting keys that widen what an invitation can do, what it can cost or who hears the
// meeting (meetings plan 4.6) change only when a person answers the CLI prompt, in either direction.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import {
  meetingsOf,
  RECOMMENDED_ORDERS,
  type SettingsDocument,
  WITH_OPERATOR_DEFAULT,
} from '../../src/settings/schema.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome, snapshot } from './helpers.js';

const meetings = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  meetingsOf((await h.stored('studio')).document as SettingsDocument);

const DEFAULTS = {
  auto_join: 'anyone',
  trusted_organisers: [],
  select: 'attendee',
  joiners: [],
  your_calendars: [],
  notes_calendars: [],
  order: ['dial_in', 'browser', 'hosted'],
  orders: RECOMMENDED_ORDERS,
  record_audio: false,
  record_audio_chosen: false,
  say_title: true,
  when_not_ready: 'join',
  few_entries_ok: false,
  greet_arrivals: true,
  wait_for_people: true,
  room_picture: 'off',
  hearing: 'captions',
  listen: 'conversation',
  stance: 'auto',
  answer_to_name: true,
  with_operator: WITH_OPERATOR_DEFAULT,
  dial_in: { notes: false, allowed_countries: [], settle_seconds: 8 },
  sync_minutes: 5,
  join_before_seconds: 30,
  late_join_minutes: 10,
  admit_wait_seconds: 300,
  operator_wait_seconds: 120,
  max_minutes: 60,
  max_joins_per_day: 8,
  max_concurrent_meetings: 1,
  keep_days: null,
  deaf_notice_seconds: 90,
  rejoin_seconds: 30,
  guest_wait_minutes: null,
  guest_alert_minutes: 5,
  ai_clients_may_join: true,
  networking: { intro_links: [], intro_post: 'ask', chat_invites: false },
  cover: { mode: 'notes', after_minutes: 5, operator_names: [] },
  companion: {
    room_voice: 'off',
    ask_about: 'own_line',
    sit_in: 'switched_on',
    private_note: 'full_note',
    notes_per_call: 5,
    note_gap_seconds: 90,
    spend_cents: 25,
    capture_feed: false,
    phone_calls: false,
    room_lines_per_call: 2,
    room_line_gap_minutes: 5,
    room_pause_seconds: 2,
  },
};
const COMPANION = DEFAULTS.companion;

/** Each protected key with a widening value, then a narrowing one, and what is stored after each. */
const CHANGES: readonly (readonly [key: string, value: string, stored: Record<string, unknown>])[] = [
  ['meetings.auto_join', 'trusted_organisers', { auto_join: 'trusted_organisers' }],
  ['meetings.auto_join', 'off', { auto_join: 'off' }],
  ['meetings.trusted_organisers.add', 'Host@Example.com', { trusted_organisers: ['host@example.com'] }],
  ['meetings.trusted_organisers.remove', 'host@example.com', { trusted_organisers: [] }],
  ['meetings.select', 'every_event', { select: 'every_event' }],
  ['meetings.select', 'attendee', { select: 'attendee' }],
  ['meetings.invite_address', 'desk@example.com', { invite_address: 'desk@example.com' }],
  ['meetings.invite_address', 'none', {}],
  ['meetings.hearing', 'stt.google', { hearing: 'stt.google' }],
  ['meetings.hearing', 'captions', { hearing: 'captions' }],
  ['meetings.record_audio', 'true', { record_audio: true, record_audio_chosen: true }],
  ['meetings.record_audio', 'false', { record_audio: false, record_audio_chosen: true }],
  ['meetings.say_title', 'false', { say_title: false }],
  ['meetings.greet_arrivals', 'false', { greet_arrivals: false }],
  ['meetings.wait_for_people', 'false', { wait_for_people: false }],
  ['meetings.say_title', 'true', { say_title: true }],
  ['meetings.when_not_ready', 'hold', { when_not_ready: 'hold' }],
  ['meetings.when_not_ready', 'join', { when_not_ready: 'join' }],
  ['meetings.few_entries_ok', 'true', { few_entries_ok: true }],
  ['meetings.few_entries_ok', 'false', { few_entries_ok: false }],
  ['meetings.greet_arrivals', 'true', { greet_arrivals: true }],
  ['meetings.wait_for_people', 'true', { wait_for_people: true }],
  ['meetings.room_picture', 'ask', { room_picture: 'ask' }],
  ['meetings.room_picture', 'off', { room_picture: 'off' }],
  // Calling a meeting's number, and doing so by itself for the operator's own meetings (PANT-4256).
  [
    'meetings.dial_in.allowed',
    'true',
    { dial_in: { allowed: true, notes: false, allowed_countries: [], settle_seconds: 8 } },
  ],
  [
    'meetings.dial_in.notes',
    'true',
    { dial_in: { allowed: true, notes: true, allowed_countries: [], settle_seconds: 8 } },
  ],
  [
    'meetings.dial_in.notes',
    'false',
    { dial_in: { allowed: true, notes: false, allowed_countries: [], settle_seconds: 8 } },
  ],
  [
    'meetings.dial_in.allowed',
    'false',
    { dial_in: { allowed: false, notes: false, allowed_countries: [], settle_seconds: 8 } },
  ],
  [
    'meetings.dial_in.allowed_countries',
    'us, GB',
    { dial_in: { allowed: false, notes: false, allowed_countries: ['US', 'GB'], settle_seconds: 8 } },
  ],
  [
    'meetings.dial_in.allowed_countries',
    'own',
    { dial_in: { allowed: false, notes: false, allowed_countries: [], settle_seconds: 8 } },
  ],
  ['meetings.order', 'hosted,dial_in,browser', { order: ['hosted', 'dial_in', 'browser'] }],
  ['meetings.order', 'dial_in', { order: ['dial_in'] }],
  // The order for one service, and the services notes are taken in (PANT-4311).
  [
    'meetings.orders.zoom',
    'dial_in,this_computer',
    { orders: { ...RECOMMENDED_ORDERS, zoom: ['dial_in', 'this_computer'] } },
  ],
  [
    'meetings.orders.zoom',
    'default',
    { orders: Object.fromEntries(Object.entries(RECOMMENDED_ORDERS).filter(([service]) => service !== 'zoom')) },
  ],
  ['meetings.notes_services', 'google_meet, zoom', { notes_services: ['google_meet', 'zoom'] }],
  ['meetings.notes_services', 'none', { notes_services: [] }],
  ['meetings.max_minutes', '240', { max_minutes: 240 }],
  ['meetings.max_minutes', '5', { max_minutes: 5 }],
  ['meetings.max_joins_per_day', '50', { max_joins_per_day: 50 }],
  ['meetings.max_joins_per_day', '1', { max_joins_per_day: 1 }],
  // Which fixed rules a meeting runs under (D41, PANT-2716).
  ['meetings.tools', 'remove_person=off', { tools: 'remove_person=off' }],
  ['meetings.stance', 'screen', { stance: 'screen' }],
  ['meetings.stance', 'host', { stance: 'host' }],
  ['meetings.stance', 'meeting', { stance: 'meeting' }],
  ['meetings.stance', 'auto', { stance: 'auto' }],
  // Networking mode's intro (PANT-2766): operator text posted to a meeting chat.
  [
    'meetings.networking.intro_text',
    'Hi all, I run a small example studio.',
    {
      networking: {
        intro_text: 'Hi all, I run a small example studio.',
        intro_links: [],
        intro_post: 'ask',
        chat_invites: false,
      },
    },
  ],
  [
    'meetings.networking.intro_links.add',
    'https://example.com/studio',
    {
      networking: {
        intro_text: 'Hi all, I run a small example studio.',
        intro_links: ['https://example.com/studio'],
        intro_post: 'ask',
        chat_invites: false,
      },
    },
  ],
  [
    'meetings.networking.intro_post',
    'auto',
    {
      networking: {
        intro_text: 'Hi all, I run a small example studio.',
        intro_links: ['https://example.com/studio'],
        intro_post: 'auto',
        chat_invites: false,
      },
    },
  ],
  [
    'meetings.networking.intro_links.remove',
    'https://example.com/studio',
    {
      networking: {
        intro_text: 'Hi all, I run a small example studio.',
        intro_links: [],
        intro_post: 'auto',
        chat_invites: false,
      },
    },
  ],
  [
    'meetings.networking.intro_post',
    'ask',
    {
      networking: {
        intro_text: 'Hi all, I run a small example studio.',
        intro_links: [],
        intro_post: 'ask',
        chat_invites: false,
      },
    },
  ],
  [
    'meetings.networking.intro_text',
    'none',
    { networking: { intro_links: [], intro_post: 'ask', chat_invites: false } },
  ],
  [
    'meetings.networking.chat_invites',
    'true',
    { networking: { intro_links: [], intro_post: 'ask', chat_invites: true } },
  ],
  [
    'meetings.networking.chat_invites',
    'false',
    { networking: { intro_links: [], intro_post: 'ask', chat_invites: false } },
  ],
  // The internal assistant sitting in (s18-sit-in): what it says and who gets what it hears.
  [
    'meetings.companion.announcement',
    'Bo is here as an AI assistant, only listening.',
    { companion: { ...COMPANION, announcement: 'Bo is here as an AI assistant, only listening.' } },
  ],
  ['meetings.companion.announcement', 'default', { companion: COMPANION }],
  [
    'meetings.companion.not_person_line',
    'No, I am an AI assistant.',
    { companion: { ...COMPANION, not_person_line: 'No, I am an AI assistant.' } },
  ],
  ['meetings.companion.not_person_line', 'default', { companion: COMPANION }],
  ['meetings.companion.room_voice', 'ask', { companion: { ...COMPANION, room_voice: 'ask' } }],
  ['meetings.companion.room_voice', 'off', { companion: COMPANION }],
  ['meetings.companion.room_voice', 'auto', { companion: { ...COMPANION, room_voice: 'auto' } }],
  ['meetings.companion.room_voice', 'off', { companion: COMPANION }],
  ['meetings.companion.room_lines_per_call', '4', { companion: { ...COMPANION, room_lines_per_call: 4 } }],
  ['meetings.companion.room_lines_per_call', '2', { companion: COMPANION }],
  ['meetings.companion.room_line_gap_minutes', '2', { companion: { ...COMPANION, room_line_gap_minutes: 2 } }],
  ['meetings.companion.room_line_gap_minutes', '5', { companion: COMPANION }],
  ['meetings.companion.room_pause_seconds', '1', { companion: { ...COMPANION, room_pause_seconds: 1 } }],
  ['meetings.companion.room_pause_seconds', '2', { companion: COMPANION }],
  ['meetings.companion.ask_about', 'word_for_word', { companion: { ...COMPANION, ask_about: 'word_for_word' } }],
  ['meetings.companion.ask_about', 'own_line', { companion: COMPANION }],
  ['meetings.companion.sit_in', 'every_attended', { companion: { ...COMPANION, sit_in: 'every_attended' } }],
  ['meetings.companion.sit_in', 'switched_on', { companion: COMPANION }],
  ['meetings.companion.private_note', 'link_only', { companion: { ...COMPANION, private_note: 'link_only' } }],
  ['meetings.companion.private_note', 'full_note', { companion: COMPANION }],
  ['meetings.companion.notes_per_call', '0', { companion: { ...COMPANION, notes_per_call: 0 } }],
  ['meetings.companion.notes_per_call', '5', { companion: COMPANION }],
  ['meetings.companion.note_gap_seconds', '600', { companion: { ...COMPANION, note_gap_seconds: 600 } }],
  ['meetings.companion.note_gap_seconds', '90', { companion: COMPANION }],
  ['meetings.companion.spend_cents', '200', { companion: { ...COMPANION, spend_cents: 200 } }],
  ['meetings.companion.spend_cents', '25', { companion: COMPANION }],
  ['meetings.companion.capture_feed', 'true', { companion: { ...COMPANION, capture_feed: true } }],
  ['meetings.companion.capture_feed', 'false', { companion: COMPANION }],
  ['meetings.companion.phone_calls', 'true', { companion: { ...COMPANION, phone_calls: true } }],
  ['meetings.companion.phone_calls', 'false', { companion: COMPANION }],
  ['meetings.companion.role_max_notes', '2', { companion: { ...COMPANION, role_max_notes: 2 } }],
  ['meetings.companion.role_max_notes', 'default', { companion: COMPANION }],
  ['meetings.companion.role_gap_seconds', '30', { companion: { ...COMPANION, role_gap_seconds: 30 } }],
  ['meetings.companion.role_gap_seconds', 'default', { companion: COMPANION }],
  ['meetings.companion.role_spend_cents', '5', { companion: { ...COMPANION, role_spend_cents: 5 } }],
  ['meetings.companion.role_spend_cents', 'default', { companion: COMPANION }],
];

describe('J3.33 settings: the protected meeting keys', () => {
  it('protected keys change only at the terminal prompt', async () => {
    const h = await settingsHome();
    expect(await meetings(h)).toEqual(DEFAULTS);
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );

    let expected: Record<string, unknown> = { ...DEFAULTS };
    for (const [key, value, stored] of CHANGES) {
      const before = await snapshot(h);
      const what = `${key} ${value}`;

      const viaApi = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.set',
        headers: bearer(TOKEN),
        payload: { slug: 'studio', key, value },
      });
      expect(viaApi.statusCode, what).toBe(202);
      expect(viaApi.json(), what).toMatchObject({ data: { pending_approval: { id: expect.any(String) } } });
      const viaMcp = await mcp.callTool('settings.set', { slug: 'studio', key, value });
      expect(JSON.parse(viaMcp.content[0]?.text ?? '{}'), what).toMatchObject({
        data: { pending_approval: { id: expect.any(String) } },
      });
      // A script, with and without --yes.
      for (const extra of [[], ['--yes']]) {
        const scripted = await h.run(['settings', 'set', 'studio', key, value, ...extra]);
        expect(scripted.code, what).toBe(1);
        expect(scripted.err, what).toMatch(
          /A person must confirm this in an interactive terminal; --yes does not apply\.\n$/,
        );
      }
      // The service refuses it too, whatever a caller claims short of the prompt.
      for (const by of [
        { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' },
        { actor: 'operator', via: 'api', confirmedVia: 'prompt' },
        { actor: 'operator', via: 'mcp' },
      ] as const) {
        const direct = await h.service.setSetting(h.home, { slug: 'studio' as never, key, value }, by as never);
        expect(direct.ok, what).toBe(false);
      }
      expect(await snapshot(h), what).toEqual(before);

      // A person at the prompt who says no changes nothing; one who says yes changes it.
      await h.run(['settings', 'set', 'studio', key, value], { confirm: async () => false });
      expect(await snapshot(h), what).toEqual(before);
      const asked: string[] = [];
      const set = await h.run(['settings', 'set', 'studio', key, value], {
        confirm: async (description) => {
          asked.push(description);
          return true;
        },
      });
      expect(set.code, `${what}: ${set.err}`).toBe(0);
      expect(asked, what).toHaveLength(1);
      expected = { ...expected, ...stored };
      if (key === 'meetings.invite_address' && value === 'none') delete expected.invite_address;
      expect(await meetings(h), what).toEqual(expected);
    }
    await mcp.close();
    await app.close();

    // Every change is in the audit with who confirmed it, and no address is.
    const rows = (await h.audit('studio')).filter((row) => row.seeded === null);
    expect(rows.map((row) => row.setting_key)).toEqual(CHANGES.map(([key]) => key));
    expect(rows.every((row) => row.confirmed_via === 'prompt')).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/example\.com/i);
    expect(JSON.stringify(rows)).not.toMatch(/example studio/i);
    expect(rows.find((row) => row.setting_key === 'meetings.dial_in.allowed_countries')).toMatchObject({
      from_value: 'own',
      to_value: 'US,GB',
    });
    // Some fifty changes, each through its own prompt.
  }, 300_000);
});
