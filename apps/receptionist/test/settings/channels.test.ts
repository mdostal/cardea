// C4.17: the optional `channels`, `text` and `notices` keys of the settings document (channels plan
// 4.2). A document stored before them parses unchanged; each fault is refused naming itself.
import { describe, expect, it } from 'vitest';
import { channelsProblem } from '../../src/settings/channels.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { parseSettingsDocument, type SettingsDocument, textLimitsOf } from '../../src/settings/schema.js';
import { textChannel } from '../channels/support.js';
import { testMechanism } from './helpers.js';

const entry = (id: string, audience = 'operator_only') => ({ id, settings: {}, audience });

describe('C4.17 settings: channels, text and notices', () => {
  it('channels key is optional and strict', () => {
    const { registry } = testMechanism([textChannel('channel.test-chat'), textChannel('channel.test-other')]);

    // A document as dev stores it today: no channels, text or notices; it parses unchanged.
    const stored = JSON.parse(JSON.stringify(defaultSettings())) as SettingsDocument;
    expect(stored).not.toHaveProperty('channels');
    const parsed = parseSettingsDocument(stored);
    expect(parsed).toEqual(stored);
    expect(parsed.settings_version).toBe(1);
    expect(channelsProblem(parsed, registry)).toBeUndefined();
    expect(textLimitsOf(parsed)).toEqual({
      idle_minutes: 30,
      messages_per_minute: 20,
      sessions_per_contact_day: 10,
      sessions_per_day: 200,
    });

    // A good document with all three keys.
    const good = parseSettingsDocument({
      ...stored,
      channels: [entry('channel.test-chat'), entry('channel.test-other', 'guests')],
      text: { idle_minutes: 240 },
      notices: { include_summary: false },
    });
    expect(channelsProblem(good, registry)).toBeUndefined();
    expect(textLimitsOf(good).idle_minutes).toBe(240);

    const refused = (document: unknown) => {
      try {
        parseSettingsDocument(document);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('the document parsed');
    };
    // Nine channels.
    const nine = Array.from({ length: 9 }, (_, i) => entry(`channel.test-${i}`));
    expect(refused({ ...stored, channels: nine })).toMatch(/channels holds at most 8 text channels/);
    // A repeated adapter id, named.
    expect(refused({ ...stored, channels: [entry('channel.test-chat'), entry('channel.test-chat')] })).toMatch(
      /channel\.test-chat is connected twice/,
    );
    // An unknown key in an entry, named.
    expect(refused({ ...stored, channels: [{ ...entry('channel.test-chat'), token: 'x' }] })).toMatch(
      /channels\.0: unknown key "token"/,
    );
    // An audience that is neither.
    expect(refused({ ...stored, channels: [entry('channel.test-chat', 'everyone')] })).toMatch(
      /audience must be operator_only or guests/,
    );
    // A text limit over its bound, named.
    expect(refused({ ...stored, text: { idle_minutes: 241 } })).toMatch(/text\.idle_minutes must be at most 240/);
    expect(refused({ ...stored, text: { messages_per_minute: 21 } })).toMatch(
      /text\.messages_per_minute must be at most 20/,
    );
    expect(refused({ ...stored, notices: { include_summary: 'yes' } })).toMatch(
      /notices\.include_summary must be true or false/,
    );

    // A live-kind adapter id (the phone channel) parses as a shape but the registry refuses it, named.
    const live = parseSettingsDocument({ ...stored, channels: [entry('channel.phone-twilio')] });
    expect(channelsProblem(live, registry)).toBe(
      'channels: channel.phone-twilio is a live channel; only text channels can be connected',
    );
    // An adapter this build does not have, and settings the adapter does not accept.
    expect(channelsProblem(parseSettingsDocument({ ...stored, channels: [entry('channel.gone')] }), registry)).toBe(
      'channels: unknown adapter channel.gone',
    );
    const badSettings = { ...entry('channel.test-chat'), settings: { other: 1 } };
    expect(channelsProblem(parseSettingsDocument({ ...stored, channels: [badSettings] }), registry)).toBe(
      'channels: invalid settings for channel.test-chat',
    );
  });
});
