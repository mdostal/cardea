// J3.95: what the bot says about a join becomes a word of the contract; its text becomes nothing.
import { describe, expect, it } from 'vitest';
import { knownResult } from '../../../src/adapters/channel/meet-browser/states.js';
import { settle } from '../../meetings/rig.js';
import { BOT_MARKER, type BotJoin } from '../../support/fake-meet-bot.js';
import { browserRig, MEETING } from './rig.js';

describe('the states of the browser bot (J3.95)', () => {
  it('bot states map to the contract', async () => {
    const settled: [BotJoin, object][] = [
      ['denied', { state: 'refused', reason: 'not_admitted' }],
      ['locked', { state: 'refused', reason: 'locked' }],
      ['not_found', { state: 'failed', reason: 'bad_target' }],
      ['sign_in', { state: 'refused', reason: 'sign_in_required' }],
      ['crashed', { state: 'failed', reason: 'provider_error' }],
    ];
    for (const [how, expected] of settled) {
      const rig = browserRig();
      rig.bot.next = how;
      const result = await rig.join();
      expect(result, how).toEqual(expected);
      expect(JSON.stringify(result)).not.toContain(BOT_MARKER);
      expect(rig.waits(), how).toBe(0);
      // The browser is not kept for a meeting it is not in.
      await rig.joiner.leave(MEETING, 'not_admitted');
      expect(rig.toolCalls('leave_meeting'), how).toBe(1);
      expect(rig.clock.pending(), how).toBe(0);
    }

    // In the waiting room: said once, the join still open, and then let in.
    const rig = browserRig();
    rig.bot.next = 'waiting';
    let result: unknown;
    const joining = rig.join().then((value) => {
      result = value;
      return value;
    });
    await settle();
    await rig.pass(60_000);
    expect(rig.waits()).toBe(1);
    expect(result).toBeUndefined();
    rig.bot.admit();
    await rig.pass(3_000);
    const joined = await joining;
    expect(joined.state).toBe('joined');
    expect(rig.waits()).toBe(1);
    await rig.joiner.dispose();

    // Crashed while it waits, and not there at all.
    const crashed = browserRig();
    crashed.bot.next = 'waiting';
    const open = crashed.join();
    await settle();
    crashed.bot.state = 'gone';
    await crashed.pass(6_000);
    await expect(open).resolves.toEqual({ state: 'failed', reason: 'provider_error' });
    const absent = browserRig();
    absent.bot.state = 'gone';
    await expect(absent.join()).resolves.toEqual({ state: 'failed', reason: 'unreachable' });
  });

  it('takes the platforms the bot knows, by link, and reads its real errors', () => {
    const { joiner } = browserRig();
    const target = { link: 'https://example.com/meeting', displayName: 'Example Desk (AI assistant)' };
    const takes = (['zoom', 'google_meet', 'teams', 'webex', 'unknown'] as const).filter((platform) =>
      joiner.canJoin({ ...target, platform }),
    );
    expect(takes).toEqual(['zoom', 'google_meet', 'teams']);
    expect(joiner.canJoin({ platform: 'zoom', displayName: target.displayName })).toBe(false);
    // Word for word what joinly 0.5.4 answers.
    const error = (what: string) => knownResult(`Error calling tool 'join_meeting': ${what}`);
    for (const what of [
      'No supported platform found for URL: https://example.com/login. Supported platforms: GoogleMeet, Teams, Zoom.',
      'Meeting link is invalid.',
      'Passcode is required but not provided.',
      'Incorrect passcode provided.',
    ]) {
      expect(error(what), what).toEqual({ state: 'failed', reason: 'bad_target' });
    }
    expect(error("Failed to perform 'join'.")).toBeUndefined();
  });

  it('leaves a join it was told to stop, at any point', async () => {
    for (const how of ['hold', 'waiting'] as const) {
      const rig = browserRig();
      rig.bot.next = how;
      const joining = rig.join();
      await settle();
      rig.abort.abort();
      await expect(joining).resolves.toEqual({ state: 'refused', reason: 'not_admitted' });
      await rig.joiner.leave(MEETING, 'cancelled');
      expect(rig.toolCalls('leave_meeting'), how).toBe(1);
      expect(rig.clock.pending(), how).toBe(0);
    }
  });
});
