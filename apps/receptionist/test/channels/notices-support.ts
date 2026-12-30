// The notice dispatcher of `src/core/main.ts` over a channels test home: the real event bus, the
// running connected channels of `studio`, and `notices.include_summary` as stored now. The summary is
// a placeholder a caller might have said; nothing here reaches a network.
import { createNoticeDispatcher } from '../../src/channels/notices.js';
import { createEventBus } from '../../src/events/index.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { slug } from '../store/fixtures.js';
import { fakeClock } from '../support/record-events.js';
import type { channelsHome } from './harness.js';

/** What the caller said, as the taken message stores it. */
export const CALLER_TEXT = 'Hi, this is Alex Example, please call me back about the invoice at 555-0100.';

export function noticesOver(h: Awaited<ReturnType<typeof channelsHome>>, summaryText = CALLER_TEXT) {
  const bus = createEventBus({ clock: fakeClock() });
  const warnings: { fields: Record<string, unknown>; message: string }[] = [];
  const summaryReads: string[] = [];
  const dispatcher = createNoticeDispatcher({
    bus,
    channelsOf: (name) => (name === 'studio' ? h.connected : undefined),
    async includeSummary(name) {
      const stored = await receptionistSettings(h.home, slug(name));
      return stored.ok && stored.settings.document.notices?.include_summary === true;
    },
    async summary(_name, messageId) {
      summaryReads.push(messageId);
      return summaryText;
    },
    async callSummary(_name, callId) {
      summaryReads.push(callId);
      return summaryText;
    },
    operatorUrl: () => 'http://127.0.0.1:4100/',
    warn: (fields, message) => warnings.push({ fields, message }),
  });
  /** A phone call that ended with a message taken. */
  const messageTaken = (sessionId = 'call-0001') =>
    bus.publish({
      scopeId: 'studio',
      sessionId,
      channel: { id: 'phone', kind: 'live' },
      type: 'session.ended',
      data: {
        outcome: 'message_taken',
        why: 'completed',
        messageId: `msg-${sessionId}`,
        endedBy: 'engine',
        durationMs: 42_000,
        turns: 6,
      },
    });
  /** A phone call that was put through and that nobody took, as the call host ends it. */
  const notTaken = (sessionId = 'call-0003') =>
    bus.publish({
      scopeId: 'studio',
      sessionId,
      channel: { id: 'channel.phone-example', kind: 'live' },
      type: 'session.ended',
      data: { outcome: 'ended', why: 'completed', endedBy: 'forward_result', durationMs: 42_000, turns: 3 },
    });
  return { notTaken, bus, dispatcher, warnings, summaryReads, messageTaken };
}
