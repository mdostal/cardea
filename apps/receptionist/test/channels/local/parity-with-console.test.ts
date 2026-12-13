// UI.68 (ui-talk-page): a local talk driven through start, say and end runs the
// same console session on the same host, so it publishes the same events and
// reaches the same outcome as the console replaying the same script.
import { describe, expect, it } from 'vitest';
import { createLocalChannel, LOCAL_CHANNEL_ID, localContact } from '../../../src/channels/local/adapter.js';
import { createEventBus } from '../../../src/events/index.js';
import { baseConfig } from '../../screening/fixtures.js';
import { conversationFixture, fakeClock, runScriptedConversation } from '../../support/scripted-conversation.js';
import { comparable, eventedHost, fixture, SALT, SCOPE_ID } from './support.js';

describe('local talk parity with the console', () => {
  it('local talk equals the console for the same script', async () => {
    for (const name of ['fit-forward.convo.yaml', 'no-fit-message.convo.yaml']) {
      const script = await fixture(name);

      const consoleBus = createEventBus({ clock: { now: () => Date.UTC(2026, 0, 1) } });
      const consoleEvents: Parameters<Parameters<typeof consoleBus.subscribe>[1]>[0][] = [];
      consoleBus.subscribe({ scopeId: SCOPE_ID }, (e) => {
        consoleEvents.push(e);
      });
      const consoleRun = await runScriptedConversation(conversationFixture(name), {
        config: baseConfig(),
        events: { bus: consoleBus, scopeId: SCOPE_ID, channel: { id: 'channel.console', kind: 'message' } },
      });

      const local = eventedHost(script, LOCAL_CHANNEL_ID);
      const channel = createLocalChannel({ salt: SALT, timers: fakeClock().timers });
      const { sessionId } = await channel.start(local.host, 'Riley test');
      expect(script.caller).toHaveLength(3);
      const turns = [];
      for (const line of script.caller) turns.push(await channel.say(sessionId, line));
      const outcome = await channel.end(sessionId);

      expect(outcome).toEqual(consoleRun.outcome);
      expect(local.events.map((e) => e.type)).toContain('session.ended');
      expect(local.events.filter((e) => e.type === 'turn.heard')).toHaveLength(3);
      expect(comparable(local.events)).toEqual(comparable(consoleEvents));
      expect(local.events.map((e) => e.channel)).toSatisfy((all: unknown[]) =>
        all.every((c) => JSON.stringify(c) === JSON.stringify({ id: LOCAL_CHANNEL_ID, kind: 'message' })),
      );
      // The local contact is the caller label's, with claimed assurance.
      expect(local.events[0]?.data).toMatchObject({
        contactId: localContact(SALT, 'Riley test').contactId,
        assurance: 'claimed',
      });
      // Each say returned that turn's replies: what reply.spoken published, in order.
      const spoken = local.events
        .filter((e) => e.type === 'reply.spoken')
        .map((e) => (e.untrusted as { text?: { text: string } } | undefined)?.text?.text);
      expect(turns.flatMap((t) => t.replies).filter((r) => spoken.includes(r))).toEqual(spoken);
      expect(channel.open()).toBe(0);
    }
  });
});
