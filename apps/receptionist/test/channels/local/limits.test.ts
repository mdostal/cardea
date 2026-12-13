// UI.70 (ui-talk-page): one receptionist runs at most two local sessions, a
// third is refused with a fixed message, and a session nobody types into for
// five minutes ends through the host's silence limit.
import { describe, expect, it } from 'vitest';
import {
  createLocalChannel,
  LOCAL_CHANNEL_ID,
  LOCAL_IDLE_MS,
  LOCAL_SESSION_LIMIT_MESSAGE,
  LOCAL_TALK_LIMITS,
  LocalTalkError,
} from '../../../src/channels/local/adapter.js';
import { fakeClock } from '../../support/scripted-conversation.js';
import { eventedHost, fixture, SALT } from './support.js';

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 1));
};

describe('local talk limits', () => {
  it('two sessions at most', async () => {
    const local = eventedHost(await fixture('no-fit-message.convo.yaml'), LOCAL_CHANNEL_ID);
    const channel = createLocalChannel({ salt: SALT, timers: fakeClock().timers });
    const first = await channel.start(local.host, 'tester one');
    const second = await channel.start(local.host, 'tester two');
    expect(channel.open()).toBe(2);

    const third = channel.start(local.host, 'tester three');
    await expect(third).rejects.toThrow(LocalTalkError);
    await expect(third).rejects.toThrow(LOCAL_SESSION_LIMIT_MESSAGE);
    // The refused session never reached the host.
    expect(local.events.filter((e) => e.type === 'session.started')).toHaveLength(2);

    // Ending one frees a place.
    await channel.end(first.sessionId);
    expect(channel.open()).toBe(1);
    const fourth = await channel.start(local.host, 'tester three');
    expect(channel.open()).toBe(2);
    await channel.end(second.sessionId);
    await channel.end(fourth.sessionId);
    expect(channel.open()).toBe(0);
  });

  it('idle sessions end', async () => {
    const fake = fakeClock();
    const local = eventedHost(
      await fixture('no-fit-message.convo.yaml'),
      LOCAL_CHANNEL_ID,
      fake.clock,
      LOCAL_TALK_LIMITS,
    );
    const channel = createLocalChannel({ salt: SALT, timers: fake.timers });
    const { sessionId } = await channel.start(local.host, 'quiet tester');
    const script = await fixture('no-fit-message.convo.yaml');
    const first = await channel.say(sessionId, script.caller[0] ?? 'Hello?');
    expect(first.outcome).toBeUndefined();
    await settle();

    // Just short of five minutes the session is still open.
    fake.elapse(LOCAL_IDLE_MS - 5_000);
    await settle();
    expect(channel.open()).toBe(1);

    // Past five minutes of no input it ends through the silence path.
    fake.elapse(10_000);
    await settle();
    expect(channel.open()).toBe(0);
    const outcome = await channel.end(sessionId);
    expect(outcome).toMatchObject({ kind: 'message_taken', why: 'limit_reached' });
    expect(local.events.at(-1)).toMatchObject({ type: 'session.ended', data: { outcome: 'message_taken' } });
    // A late say gets the outcome, not a new turn.
    expect(await channel.say(sessionId, 'are you there?')).toEqual({ replies: [], outcome });
    expect(fake.activeTimers()).toBe(0);
  });
});
