// J3.93: the bot hears meetings, so it is on this machine or it is not used: not from a setting, not
// from a file, not because something on this machine points elsewhere.
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import type { Scope } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectBot } from '../../../src/adapters/channel/meet-browser/client.js';
import {
  checkBot,
  type MeetBrowserChannel,
  meetBrowserDescriptor,
} from '../../../src/adapters/channel/meet-browser/descriptor.js';
import { createMeetBrowserJoiner } from '../../../src/adapters/channel/meet-browser/joiner.js';
import {
  MEET_BROWSER_ID,
  MeetBrowserSettingsSchema,
  NotLoopbackError,
} from '../../../src/adapters/channel/meet-browser/settings.js';
import { meetingsOf, type SettingsDocument } from '../../../src/settings/schema.js';
import { receptionistSettings } from '../../../src/settings/service.js';
import { meetingClock } from '../../meetings/rig.js';
import { type MeetingsHome, meetingsHome, person } from '../../operations/meetings-home.js';
import { slug } from '../../store/fixtures.js';
import { fakeMeetBot } from '../../support/fake-meet-bot.js';
import { SLUG } from '../../support/fake-providers.js';
import { MEETING, TARGET } from './rig.js';

const ELSEWHERE = [
  'http://192.0.2.10:8765',
  'http://meeting-bot.example.com:8765',
  'http://0.0.0.0:8765',
  'http://127.0.0.1.example.com:8765',
  'https://127.0.0.1:8765',
  'http://user:word@127.0.0.1:8765',
  'http://127.0.0.1:8765/mcp',
  'http://127.0.0.1:8765/?to=http://192.0.2.10',
  'http://[::ffff:192.0.2.10]:8765',
  'file:///etc/hosts',
  '127.0.0.1:8765',
];

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) await close();
});

/** A server on this machine that sends every request on to `to`. */
async function redirecting(to: string) {
  const server: Server = createServer((_req, res) => res.writeHead(307, { location: to }).end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const joinAt = (botUrl: string) =>
  createMeetBrowserJoiner({ botUrl, clock: meetingClock() }).join({
    meetingId: MEETING,
    target: TARGET,
    signal: new AbortController().signal,
    onWaiting: () => {},
  });

describe('where the meeting bot may be (J3.93)', () => {
  it('talks to this machine only', async () => {
    // In the settings: refused, and the reason says loopback.
    for (const loopback_url of ELSEWHERE) {
      const parsed = MeetBrowserSettingsSchema.safeParse({ loopback_url });
      expect(parsed.success, loopback_url).toBe(false);
      expect(parsed.error?.issues[0]?.message, loopback_url).toContain('loopback');
    }
    for (const loopback_url of [
      'http://127.0.0.1:8765',
      'http://127.9.9.9:1',
      'http://localhost:80',
      'http://[::1]:9',
    ]) {
      expect(MeetBrowserSettingsSchema.safeParse({ loopback_url }).success, loopback_url).toBe(true);
    }

    // In a file of settings, by a person at the terminal: refused by name, nothing asked of anybody.
    const fetched = vi.spyOn(globalThis, 'fetch');
    const h: MeetingsHome = await meetingsHome({ realJoiners: true });
    closers.push(() => h.close());
    const file = join(dirname(h.home), 'bot.json');
    writeFileSync(file, JSON.stringify({ loopback_url: ELSEWHERE[0] }));
    const run = await h.run(['meetings', 'joiners', 'add', SLUG, MEET_BROWSER_ID, '--settings', file], person);
    expect(run.exitCode).toBe(1);
    expect(run.err).toContain('loopback');
    const stored = await receptionistSettings(h.home, slug(SLUG));
    expect(stored.ok && meetingsOf(stored.settings.document as SettingsDocument).joiners).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();

    // At connect, whoever made the joiner: refused before any request.
    const limits = { timeoutMs: 5_000 };
    await expect(connectBot({ botUrl: ELSEWHERE[0] as string, displayName: 'x' }, limits)).rejects.toThrow(/loopback/);
    expect(await joinAt(ELSEWHERE[0] as string)).toEqual({ state: 'failed', reason: 'unreachable' });
    expect(fetched).not.toHaveBeenCalled();

    // Through a redirect: not followed, to another machine or to this one.
    for (const to of ['http://192.0.2.10:8765/mcp/', 'http://127.0.0.1:1/mcp/']) {
      const botUrl = await redirecting(to);
      await expect(connectBot({ botUrl, displayName: 'x' }, limits)).rejects.toBeInstanceOf(NotLoopbackError);
      expect(await joinAt(botUrl)).toEqual({ state: 'failed', reason: 'unreachable' });
      expect(await checkBot(botUrl, 'reachable')).toMatchObject({ ok: false });
      for (const [asked] of fetched.mock.calls) expect(String(asked).startsWith(`${botUrl}/`)).toBe(true);
      fetched.mockClear();
    }
  });

  it('goes into Zoom and Teams only while the bot runs, into Google Meet without it (PANT-3879)', async () => {
    const reach = async (botUrl: string) => {
      const scope = { id: SLUG, secrets: { get: () => undefined } } as unknown as Scope;
      const made = (await meetBrowserDescriptor().create(scope, { loopback_url: botUrl })) as MeetBrowserChannel;
      const said = await Promise.all(
        (['google_meet', 'zoom', 'teams', 'webex'] as const).map((p) => made.reaches?.(p)),
      );
      await made.dispose();
      return said;
    };
    const served = await fakeMeetBot().listen();
    expect(await reach(served.url)).toEqual([true, true, true, false]);
    await served.close();
    expect(await reach(served.url)).toEqual([true, false, false, false]);
  });

  it('works over the real wire, with a name of any script in plain headers', async () => {
    const bot = fakeMeetBot();
    const served = await bot.listen();
    closers.push(() => served.close());
    const fetched = vi.spyOn(globalThis, 'fetch');
    expect(await checkBot(served.url, 'usable')).toEqual({ ok: true });
    const joiner = createMeetBrowserJoiner({ botUrl: served.url, clock: meetingClock() });
    const target = { ...TARGET, displayName: 'Büro 受付 (AI assistant)' };
    const result = await joiner.join({
      meetingId: MEETING,
      target,
      signal: new AbortController().signal,
      onWaiting: () => {},
    });
    expect(result.state).toBe('joined');
    if (result.state === 'joined' && result.media.kind === 'text') await result.media.speak('Good morning.');
    expect(bot.spoken).toEqual(['Good morning.']);
    await joiner.leave(MEETING, 'outcome');
    expect(bot.calls.at(-1)?.tool).toBe('leave_meeting');
    const sent = new Headers(fetched.mock.calls.at(-1)?.[1]?.headers).get('joinly-settings') as string;
    expect(sent).toMatch(/^[\x20-\x7e]+$/);
    expect(JSON.parse(sent).name).toBe(target.displayName);

    // Another service on that port, and one that lacks a tool.
    bot.tools = bot.tools.filter((name) => name !== 'speak_text');
    expect(await checkBot(served.url, 'usable')).toMatchObject({ ok: false, reason: expect.stringContaining('0.5.4') });
  });
});
