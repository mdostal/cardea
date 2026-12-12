// Shared setup for the local channel tests (ui-talk-page): the real host over a
// fixture's scripted model decisions, decorated with the event decorators.
import type { ConversationLimits } from '@cardea/conversation';
import { type ConvoScript, createScriptedHost, loadConvoScript } from '../../../src/channels/scripted.js';
import { type ConversationEvent, createEventBus } from '../../../src/events/index.js';
import { baseConfig } from '../../screening/fixtures.js';
import { conversationFixture } from '../../support/scripted-conversation.js';

export const SCOPE_ID = 'rc-talk-test';
export const SALT = 'local-talk-test-salt';

export async function fixture(name: string): Promise<ConvoScript> {
  return loadConvoScript(conversationFixture(name));
}

/** A scripted host publishing on its own bus as `channelId`; `events` collects what it published. */
export function eventedHost(
  script: ConvoScript,
  channelId: string,
  clock: { now(): number } = { now: () => Date.UTC(2026, 0, 1) },
  limits?: ConversationLimits,
) {
  const bus = createEventBus({ clock });
  const events: ConversationEvent[] = [];
  bus.subscribe({ scopeId: SCOPE_ID }, (e) => {
    events.push(e);
  });
  const lines: string[] = [];
  const scripted = createScriptedHost(script, {
    config: baseConfig(),
    clock,
    write: (line) => lines.push(line),
    ...(limits ? { limits } : {}),
    events: { bus, scopeId: SCOPE_ID, channel: { id: channelId, kind: 'message' } },
  });
  return { ...scripted, bus, events, lines };
}

/** Event fields that differ by channel or by run; the rest must match. */
export function comparable(events: readonly ConversationEvent[]) {
  return events.map((e) => {
    const data = { ...(e.data as Record<string, unknown>) };
    delete data.contactId;
    return { type: e.type, data, untrusted: e.untrusted };
  });
}
