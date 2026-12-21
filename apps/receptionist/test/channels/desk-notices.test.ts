import { expect, it, vi } from 'vitest';
import { createNoticeDispatcher } from '../../src/channels/notices.js';
import { createEventBus } from '../../src/events/index.js';
import { fakeClock } from '../support/record-events.js';

it('alerts operator channels immediately and checks for a daily report once per UTC day', async () => {
  vi.useFakeTimers();
  const bus = createEventBus({ clock: fakeClock() });
  const sent: string[] = [];
  const dispatcher = createNoticeDispatcher({
    bus,
    channelsOf: () => ({
      running: (audience) =>
        audience === 'operator_only'
          ? [
              {
                id: 'ops',
                instance: {
                  async notify({ text }) {
                    sent.push(text);
                  },
                },
              },
            ]
          : [],
    }),
    operatorUrl: () => 'https://desk.example/',
    includeSummary: async () => true,
    warn: () => {},
    daily: { slugs: () => ['studio'], claim: async () => 'Report' },
  });
  try {
    const ref = {
      scopeId: 'studio',
      sessionId: 'session-1',
      channel: { id: 'channel.gmail', kind: 'message' as const },
    };
    bus.publish({
      ...ref,
      type: 'triage.routed',
      data: {
        route: 'escalate_or_book',
        held: false,
        verified: true,
        seller: false,
        signals: [],
        classifier: 'not_needed',
      },
    });
    for (const knownContact of [false, true])
      bus.publish({
        ...ref,
        type: 'triage.quarantined',
        data: { knownContact, quarantineId: 'private-id', signals: ['impersonation'] },
      });
    bus.publish({
      ...ref,
      type: 'policy.refused',
      data: { severity: 1, surface: 'reply', recipientTier: 'outsiders', linkTier: 'clients', links: 1 },
    });
    bus.publish({ ...ref, type: 'inbound.handoff_mismatch', data: { field: 'stage' } });
    await dispatcher.settled();
    expect(sent).toEqual(
      [
        'Inbound escalation.',
        'Known contact quarantined.',
        'Policy refused an outbound reply.',
        'Handoff mismatch.',
      ].map((line) => `${line}\nhttps://desk.example/ui/inbox`),
    );
    vi.setSystemTime(new Date('2026-01-01T23:57:30Z'));
    await vi.advanceTimersByTimeAsync(180000);
    await dispatcher.settled();
    expect(sent.slice(4)).toEqual(['Report', 'Report']);
  } finally {
    dispatcher.close();
    vi.useRealTimers();
  }
});
