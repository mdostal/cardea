// PANT-3005: a typed caller the operator vouched for at the terminal (`cardea talk --vouched`) is marked in
// the live view, so it is told apart from a carrier-vouched call; a session without the mark shows none.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { LiveHeader } from '../../src/live/LiveHeader';
import { reduceEvents } from '../../src/live/reduce';

const base = {
  scopeId: 'desk',
  sessionId: 's-vouched-1',
  at: '2026-12-18T10:00:00.000Z',
  channel: { id: 'channel.console', kind: 'message' },
  untrusted: {},
};

function started(data: Record<string, unknown>): StreamEvent {
  return { ...base, seq: 1, type: 'session.started', data: { contactId: 'c1', mode: 'screen', controls: [], ...data } };
}

describe('Live view: vouched at the terminal (PANT-3005)', () => {
  it('marks a session the operator vouched for, and only that one', () => {
    const vouched = reduceEvents([started({ assurance: 'carrier_attested', vouchedBy: 'terminal' })]).sessions[0];
    if (!vouched) throw new Error('expected a session view');
    expect(vouched.session.vouchedBy).toBe('terminal');
    const { unmount } = render(<LiveHeader view={vouched} now={() => Date.parse(base.at)} />);
    expect(screen.getByText('Vouched at the terminal')).toBeTruthy();
    unmount();

    // A carrier-vouched call has the same assurance and no mark.
    const carrier = reduceEvents([started({ assurance: 'carrier_attested' })]).sessions[0];
    if (!carrier) throw new Error('expected a session view');
    expect(carrier.session.vouchedBy).toBeUndefined();
    render(<LiveHeader view={carrier} now={() => Date.parse(base.at)} />);
    expect(screen.queryByText('Vouched at the terminal')).toBeNull();

    // Only the one known value marks it.
    const odd = reduceEvents([started({ assurance: 'claimed', vouchedBy: 'caller' })]).sessions[0];
    expect(odd?.session.vouchedBy).toBeUndefined();
  });
});
