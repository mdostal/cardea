// J3.129, J3.130: the optional `meetings` block of the settings document (meetings plan 4.6): what a
// document stored before it reads as, the limit of every key, and the joiners, which no one types.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { defaultSettings } from '../../src/settings/presets.js';
import {
  MEETING_NUMBERS,
  type MeetingNumberKey,
  meetingsOf,
  parseSettingsDocument,
  type SettingsDocument,
  WITH_OPERATOR_DEFAULT,
} from '../../src/settings/schema.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome, snapshot } from './helpers.js';

const block = (key: string, value: unknown) =>
  key.startsWith('dial_in.') ? { dial_in: { [key.slice('dial_in.'.length)]: value } } : { [key]: value };

const COUNTRIES = 'US CA GB IE FR DE ES IT NL BE CH AT SE NO DK FI PL PT CZ GR HU'.split(' ');
const addresses = (n: number) => Array.from({ length: n }, (_, i) => `host-${i}@example.com`);
const joiners = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `channel.joiner-${i}`, settings: {} }));

describe('J3.129 settings: the meetings block', () => {
  it('switches Meet listening with terminal confirmation on the same install', async () => {
    const h = await settingsHome();
    const command = ['settings', 'set', 'studio', 'meetings.hearing'];
    expect((await h.run([...command, 'stt.google', '--yes'])).code).toBe(1);
    for (const mode of ['stt.google', 'voice_runtime', 'captions']) {
      const changed = await h.run([...command, mode], { confirm: async () => true });
      expect(changed.err).toBe('');
      expect(changed.code).toBe(0);
      expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(new RegExp(`meetings\\.hearing +${mode}\n`));
    }
  });

  it('old documents and limits', async () => {
    const stored = JSON.parse(JSON.stringify(defaultSettings())) as SettingsDocument;
    expect(stored).not.toHaveProperty('meetings');
    expect(parseSettingsDocument(stored)).toEqual(stored);
    expect(meetingsOf(parseSettingsDocument(stored))).toMatchObject({ auto_join: 'anyone', keep_days: null });
    expect(meetingsOf(stored).trusted_organisers).toEqual([]);

    const parse = (meetings: unknown) => parseSettingsDocument({ ...stored, meetings }).meetings;
    const refused = (meetings: unknown): string => {
      try {
        parse(meetings);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error(`the document parsed: ${JSON.stringify(meetings)}`);
    };

    // Numbers: kept at both limits, refused just past each, naming the key and what it may be.
    for (const [key, { min, max }] of Object.entries(MEETING_NUMBERS)) {
      for (const value of [min, max]) expect(parse(block(key, value))).toEqual(block(key, value));
      for (const value of [min - 1, max + 1, min + 0.5, '5', null]) {
        expect(refused(block(key, value)), `${key} ${value}`).toBe(
          `the settings are not valid: meetings.${key} must be a whole number from ${min} to ${max}`,
        );
      }
    }
    // Lists: kept full, refused one past, and with a repeat.
    for (const [key, full, over, message] of [
      ['trusted_organisers', addresses(100), addresses(101), /meetings\.trusted_organisers must be at most 100/],
      ['joiners', joiners(8), joiners(9), /meetings\.joiners must be at most 8/],
      [
        'dial_in.allowed_countries',
        COUNTRIES.slice(0, 20),
        COUNTRIES,
        /allowed_countries must be at most 20 two-letter/,
      ],
      [
        'order',
        ['hosted', 'browser', 'dial_in'],
        ['dial_in', 'browser', 'hosted', 'hosted'],
        /meetings\.order must be/,
      ],
    ] as const) {
      expect(parse(block(key, full))).toEqual(block(key, full));
      expect(refused(block(key, over))).toMatch(message);
      expect(refused(block(key, [full[0], full[0]]))).toMatch(new RegExp(`meetings\\.${key}`));
    }
    // Words, flags, addresses and unknown keys.
    expect(refused({ auto_join: 'always' })).toMatch(/meetings\.auto_join must be trusted_organisers, anyone, off/);
    expect(refused({ select: 'all' })).toMatch(/meetings\.select must be attendee, every_event/);
    expect(refused({ listen: 'never' })).toMatch(/meetings\.listen must be conversation, addressed/);
    expect(refused({ stance: 'phone' })).toMatch(/meetings\.stance must be auto, host, meeting, screen/);
    expect(refused({ deaf_notice_seconds: 601 })).toMatch(
      /meetings\.deaf_notice_seconds must be a whole number from 0 to 600/,
    );
    expect(refused({ order: [] })).toMatch(/meetings\.order must be one or more of dial_in, browser, hosted/);
    expect(refused({ record_audio: 'yes' })).toMatch(/meetings\.record_audio must be true or false/);
    expect(refused({ dial_in: { allowed_countries: ['ZZ'] } })).toMatch(/meetings\.dial_in\.allowed_countries must be/);
    // Stored lower case; a look-alike letter is not an address.
    for (const value of ['Desk@example.com', 'desk', 'dеsk@example.com', 'a@example.com b@example.com']) {
      const message = refused({ invite_address: value });
      expect(message).toMatch(/meetings\.invite_address must be an email address/);
      expect(message).not.toContain(value);
    }
    expect(refused({ surprise: true })).toMatch(/meetings: unknown key "surprise"/);

    // The same limits at `settings set`, and reading never writes the stored document.
    const h = await settingsHome();
    const before = await snapshot(h);
    expect((await h.run(['settings', 'show', 'studio'])).code).toBe(0);
    expect(await snapshot(h)).toEqual(before);
    for (const [key, { min, max }] of Object.entries(MEETING_NUMBERS) as [
      MeetingNumberKey,
      (typeof MEETING_NUMBERS)[MeetingNumberKey],
    ][]) {
      const confirm = async () => true;
      for (const value of [min - 1, max + 1]) {
        const set = await h.run(['settings', 'set', 'studio', '--', `meetings.${key}`, String(value)], { confirm });
        expect(set.code).toBe(1);
        expect(set.err).toBe(
          `error: meetings.${key} must be a whole number from ${min} to ${max}${key === 'keep_days' ? ', or keep' : key === 'guest_wait_minutes' ? ', or booked_end' : ''}\n`,
        );
      }
      for (const value of [max, min]) {
        const set = await h.run(['settings', 'set', 'studio', `meetings.${key}`, String(value)], { confirm });
        expect(set.err).toBe('');
      }
      expect((await h.stored('studio')).document).toMatchObject({ meetings: block(key, min) });
    }
  });

  it('a shorter keep_days needs a confirmation, as a retention period does', async () => {
    const h = await settingsHome();
    const refused = await h.run(['settings', 'set', 'studio', 'meetings.keep_days', '3']);
    expect(refused.code).toBe(1);
    expect((await h.stored('studio')).document).not.toHaveProperty('meetings.keep_days');
    expect((await h.run(['settings', 'set', 'studio', 'meetings.keep_days', '3', '--yes'])).code).toBe(0);
    expect((await h.stored('studio')).document).toMatchObject({ meetings: { keep_days: 3 } });
    // A period that was stored before the default changed (PANT-4255) stays.
    expect(meetingsOf({ ...defaultSettings(), meetings: { keep_days: 30 } }).keep_days).toBe(30);
  });
});

describe('J3.130 settings: the joiners', () => {
  it('joiners are not a setting to type', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    const input = { slug: 'studio', key: 'meetings.joiners', value: 'channel.example' };
    for (const extra of [[], ['--yes']]) {
      const result = await h.run(['settings', 'set', 'studio', input.key, input.value, ...extra], {
        confirm: async () => true,
      });
      expect(result.code).toBe(1);
      expect(result.err).toMatch(/meetings\.joiners\.add/);
    }
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never }),
    });
    await app.ready();
    const viaApi = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: input,
    });
    expect(viaApi.statusCode).toBeGreaterThanOrEqual(400);
    expect(viaApi.body).toMatch(/meetings\.joiners\.add/);
    const mcp = createMcpServer(operations, { home: h.home, services: h.service as never }, { scope: 'full' });
    const viaMcp = await mcp.callTool('settings.set', input);
    expect(viaMcp.isError).toBe(true);
    expect(viaMcp.content[0]?.text).toMatch(/meetings\.joiners\.add/);
    await mcp.close();
    await app.close();
    expect(await snapshot(h)).toEqual(before);

    const shown = JSON.parse((await h.run(['settings', 'show', 'studio', '--json'])).out) as {
      settings: { setting: string; value: unknown }[];
    };
    expect(
      Object.fromEntries(
        shown.settings.filter((row) => row.setting.startsWith('meetings.')).map((row) => [row.setting, row.value]),
      ),
    ).toEqual({
      'meetings.auto_join': 'anyone',
      'meetings.trusted_organisers': 'none',
      'meetings.select': 'attendee',
      'meetings.invite_address': 'none',
      'meetings.operator_address': 'none',
      'meetings.joiners': 'none',
      'meetings.your_calendars': 'none',
      'meetings.notes_calendars': 'none',
      'meetings.order': 'dial_in, browser, hosted',
      'meetings.orders.google_meet': 'browser, dial_in, hosted, afterwards',
      'meetings.orders.zoom': 'dial_in, hosted, this_computer, afterwards',
      'meetings.orders.teams': 'dial_in, browser, hosted, this_computer, afterwards',
      'meetings.orders.webex': 'dial_in, hosted, this_computer',
      'meetings.notes_services': 'not chosen',
      'meetings.record_audio': 'not chosen',
      'meetings.say_title': true,
      'meetings.when_not_ready': 'join',
      'meetings.few_entries_ok': false,
      'meetings.greet_arrivals': true,
      'meetings.wait_for_people': true,
      'meetings.room_picture': 'off',
      'meetings.hearing': 'captions',
      'meetings.listen': 'conversation',
      'meetings.tools': 'default',
      'meetings.stance': 'auto',
      'meetings.answer_to_name': true,
      'meetings.with_operator': WITH_OPERATOR_DEFAULT,
      'meetings.dial_in.allowed': 'not chosen',
      'meetings.dial_in.notes': false,
      'meetings.dial_in.allowed_countries': 'own',
      'meetings.dial_in.settle_seconds': 8,
      'meetings.sync_minutes': 5,
      'meetings.join_before_seconds': 30,
      'meetings.late_join_minutes': 10,
      'meetings.admit_wait_seconds': 300,
      'meetings.operator_wait_seconds': 120,
      'meetings.max_minutes': 60,
      'meetings.max_joins_per_day': 8,
      'meetings.max_concurrent_meetings': 1,
      'meetings.keep_days': 'keep',
      'meetings.deaf_notice_seconds': 90,
      'meetings.rejoin_seconds': 30,
      'meetings.guest_wait_minutes': 'booked_end',
      'meetings.guest_alert_minutes': 5,
      'meetings.opening_line': 'default',
      'meetings.display_name': 'default',
      'meetings.ai_clients_may_join': true,
      'meetings.networking.intro_text': 'none',
      'meetings.networking.intro_links': 'none',
      'meetings.networking.intro_post': 'ask',
      'meetings.networking.chat_invites': false,
      'meetings.cover.mode': 'notes',
      'meetings.cover.after_minutes': 5,
      'meetings.cover.operator_names': 'none',
      'meetings.cover.operator_spoken_name': 'none',
      'meetings.companion.announcement': 'default',
      'meetings.companion.not_person_line': 'default',
      'meetings.companion.room_voice': 'off',
      'meetings.companion.ask_about': 'own_line',
      'meetings.companion.sit_in': 'switched_on',
      'meetings.companion.private_note': 'full_note',
      'meetings.companion.notes_per_call': 5,
      'meetings.companion.note_gap_seconds': 90,
      'meetings.companion.spend_cents': 25,
      'meetings.companion.room_lines_per_call': 2,
      'meetings.companion.room_line_gap_minutes': 5,
      'meetings.companion.room_pause_seconds': 2,
      'meetings.companion.capture_feed': false,
      'meetings.companion.phone_calls': false,
      'meetings.companion.role_max_notes': 'default',
      'meetings.companion.role_gap_seconds': 'default',
      'meetings.companion.role_spend_cents': 'default',
    });
  });
});
