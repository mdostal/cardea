// J3.100: a way into meetings that is not running is found before the meeting, with the command that
// starts it, and never by an error.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEET_BROWSER_ID, startCommand } from '../../../src/adapters/channel/meet-browser/settings.js';
import { type MeetingsHome, meetingsHome, person } from '../../operations/meetings-home.js';
import { fakeMeetBot } from '../../support/fake-meet-bot.js';
import { SLUG } from '../../support/fake-providers.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

describe('the doctor and the browser bot (J3.100)', () => {
  it('doctor says how to start the bot', async () => {
    h = await meetingsHome({ realJoiners: true });
    const served = await fakeMeetBot().listen();
    const file = join(dirname(h.home), 'bot.json');
    writeFileSync(file, JSON.stringify({ loopback_url: served.url }));
    await h.must(['meetings', 'joiners', 'add', SLUG, MEET_BROWSER_ID, '--settings', file], person);
    const findings = async () =>
      (await (h as MeetingsHome).services.doctor((h as MeetingsHome).home)).filter(({ message }) =>
        message.includes(MEET_BROWSER_ID),
      );
    expect(await findings()).toEqual([
      { level: 'ok', message: `${SLUG} ${MEET_BROWSER_ID}: it answers on this machine.` },
    ]);
    // Looking opens no browser: one question about its health and nothing more.
    expect(served.requests.filter((line) => line.startsWith('GET /health')).length).toBeGreaterThan(1);
    const before = served.requests.length;
    await findings();
    expect(served.requests.slice(before)).toEqual(['GET /health']);
    await served.close();

    vi.stubGlobal('fetch', () => {
      throw new Error('the network is off');
    });
    const [off, ...more] = await findings();
    expect(more).toEqual([]);
    expect(off?.level).toBe('warn');
    expect(off?.message).toContain('not reachable on this machine');
    expect(off?.fix).toContain(startCommand(served.url));
    expect(JSON.stringify(off)).not.toContain('the network is off');
  });
});
