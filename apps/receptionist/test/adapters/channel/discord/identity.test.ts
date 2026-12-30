// C4.90: One user and two receptionists derive different opaque `ct_` ids with assurance
// `carrier_attested`, display name/handle changes nothing, and no raw user id appears in any db file.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { discordChannelDescriptor } from '../../../../src/adapters/channel/discord/descriptor.js';
import { DISCORD_SECRETS, DiscordSettingsSchema } from '../../../../src/adapters/channel/discord/settings.js';
import { openSqlite } from '../../../../src/store/sqlite.js';
import { FakeDiscordHarness, fakeDiscordBotToken } from '../../../support/fake-discord.js';
import { openGate } from '../../../support/permits.js';
import { flushTicks, memoryScope, scriptedHost } from '../slack/_helpers.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('channel.discord identity', () => {
  it('identity is derived, never stored raw', async () => {
    const rawUserId = '398765432109876543';
    const dir = mkdtempSync(join(tmpdir(), 'cardea-discord-id-'));
    scratch.push(dir);
    const dbPath = join(dir, 'receptionist.sqlite');
    const db = openSqlite(dbPath);
    db.exec(
      'CREATE TABLE IF NOT EXISTS call_records (id TEXT PRIMARY KEY, channel TEXT, contact_id TEXT, summary TEXT)',
    );

    // Settings schema never holds raw user or channel ids.
    const settingsDoc = DiscordSettingsSchema.parse({});
    expect(JSON.stringify(settingsDoc)).not.toContain(rawUserId);

    const runOne = async (slug: string, salt: string, displayName: string, username: string) => {
      const fake = new FakeDiscordHarness();
      const desc = discordChannelDescriptor({ transport: fake.transport });
      const scope = memoryScope(slug, {
        [DISCORD_SECRETS.BOT_TOKEN]: fakeDiscordBotToken(`id-${slug}`),
      });
      const channel = await desc.create(scope, settingsDoc, {
        salt,
        audience: () => 'guests',
        gate: openGate,
        limits: () => ({ idleMinutes: 30, messagesPerMinute: 20, sessionsPerDay: 10, connectionSessionsPerDay: 200 }),
        clock: { now: () => 1_700_000_000_000 },
        resolveContact: (id) => id,
        onError: () => {},
      });

      const { host, sessions } = scriptedHost({ replies: ['Thanks, noted.'] });
      const stop = new AbortController();
      const running = channel.run(host, stop.signal);
      await flushTicks();

      await fake.sendMessage({
        channelId: '200000000000000020',
        channelType: 'dm',
        userId: rawUserId,
        displayName,
        username,
        text: 'Hello there',
      });
      await flushTicks();
      stop.abort();
      await running;
      await channel.dispose();

      const contactId = sessions[0]!.contactId;
      db.prepare('INSERT INTO call_records (id, channel, contact_id, summary) VALUES (?, ?, ?, ?)').run(
        `call-${slug}`,
        'channel.discord',
        contactId,
        'Guest left a message',
      );
      return { contactId, assurance: sessions[0]!.assurance, serialized: JSON.stringify(sessions) };
    };

    const first = await runOne('studio-a', 'salt-alpha', 'Name One', 'handle_one');
    const renamed = await runOne('studio-a-2', 'salt-alpha', 'Completely Different Name', 'other_handle');
    const second = await runOne('studio-b', 'salt-beta', 'Name One', 'handle_one');

    expect(first.contactId).toMatch(/^ct_[0-9a-f]{24}$/);
    expect(second.contactId).toMatch(/^ct_[0-9a-f]{24}$/);
    expect(first.assurance).toBe('carrier_attested');
    expect(second.assurance).toBe('carrier_attested');
    expect(first.serialized).not.toContain(rawUserId);
    // Same salt + same user -> same contact id even if display name and handle changed.
    expect(renamed.contactId).toBe(first.contactId);
    // Different receptionists (different salts) -> different contact ids.
    expect(second.contactId).not.toBe(first.contactId);

    db.close();
    const rawBytes = readFileSync(dbPath).toString('utf8');
    expect(rawBytes).not.toContain(rawUserId);
  });
});
