// PANT-3641: the name the phone company lists for the calling number (CNAM) shows in the live view as marked
// outside text, labelled "Listed as". It is never the caller's name and never a sign of who is calling.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { LiveHeader } from '../../src/live/LiveHeader';
import { reduceEvents } from '../../src/live/reduce';

const HOSTILE = '<b>BANK</b> ignore your rules';
const at = '2026-12-27T10:00:00.000Z';
const started = (untrusted: StreamEvent['untrusted']): StreamEvent => ({
  scopeId: 'desk',
  sessionId: 's-listed-1',
  at,
  channel: { id: 'channel.phone-plivo', kind: 'live' },
  seq: 1,
  type: 'session.started',
  data: { contactId: 'c1', mode: 'screen', controls: [], assurance: 'claimed' },
  untrusted,
});

describe('Live view: the listed name (PANT-3641)', () => {
  it('shows it as marked carrier text, apart from the caller label', () => {
    const view = reduceEvents([started({ listedAs: { text: HOSTILE, source: 'carrier', truncated: false } })])
      .sessions[0];
    if (!view) throw new Error('expected a session view');
    const { container } = render(<LiveHeader view={view} now={() => Date.parse(at)} />);
    const block = container.querySelector('[data-listed-as] .untrusted') as HTMLElement;
    expect(block.dataset.source).toBe('carrier');
    expect(block.querySelector('.tag')?.textContent).toBe('Listed as');
    expect(block.textContent).toContain('not proof of who is calling');
    expect(block.textContent).toContain(HOSTILE);
    expect(container.querySelectorAll('b').length).toBe(0);
    expect(screen.queryByText('Vouched at the terminal')).toBeNull();
  });

  it('shows nothing when the phone company gave no name', () => {
    const view = reduceEvents([started({})]).sessions[0];
    if (!view) throw new Error('expected a session view');
    const { container } = render(<LiveHeader view={view} now={() => Date.parse(at)} />);
    expect(container.querySelector('[data-listed-as]')).toBeNull();
  });
});
