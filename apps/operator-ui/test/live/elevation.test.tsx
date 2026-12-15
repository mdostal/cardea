import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { LiveHeader } from '../../src/live/LiveHeader';
import { reduceEvents } from '../../src/live/reduce';
import { eventLineText } from '../../src/live/text';

const base = {
  scopeId: 'desk',
  sessionId: 's-elev-1',
  at: '2026-12-15T20:00:00.000Z',
  channel: { id: 'phone', kind: 'live' },
  untrusted: {},
};

describe('Live view elevation badge and events (PANT-2677)', () => {
  it('shows Elevated badge when elevated and clears it on re-lock', () => {
    const events: StreamEvent[] = [
      {
        ...base,
        seq: 1,
        type: 'session.started',
        data: { contactId: 'c1', assurance: 'claimed', mode: 'screen', controls: [] },
      },
      { ...base, seq: 2, type: 'elevation.state', data: { state: 'elevated', method: 'passphrase' } },
    ];

    const elevatedState = reduceEvents(events);
    const view = elevatedState.sessions[0];
    if (!view) throw new Error('expected elevated session view');
    expect(view.elevated).toBe(true);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0]?.kind === 'event' ? eventLineText(view.lines[0]) : '').toBe('elevated: passphrase accepted');

    const { rerender } = render(<LiveHeader view={view} now={() => Date.parse(base.at)} />);
    expect(screen.getByText('Elevated')).toBeTruthy();

    const relockedState = reduceEvents([
      ...events,
      { ...base, seq: 3, type: 'elevation.state', data: { state: 'relocked', method: 'outside_party' } },
    ]);
    const relockedView = relockedState.sessions[0];
    if (!relockedView) throw new Error('expected relocked session view');
    expect(relockedView.elevated).toBe(false);
    expect(relockedView.lines[1]?.kind === 'event' ? eventLineText(relockedView.lines[1]) : '').toBe(
      're-locked: outside party present',
    );

    rerender(<LiveHeader view={relockedView} now={() => Date.parse(base.at)} />);
    expect(screen.queryByText('Elevated')).toBeNull();
  });
});
