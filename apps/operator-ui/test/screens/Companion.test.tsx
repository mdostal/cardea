// S18.24 (s18-private-notes, PANT-3349): the internal assistant's private notes on the live panel. Guest text in a
// note, or in the source line it quotes, is shown as text, never as HTML; each note says where it went.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push, renderPanel } from '../support/live';

const MEETING = 'mtg-0001';
const AT = '2026-01-01T10:00:00.000Z';
const NOTE = 'Ask about <img src=x onerror="alert(1)"> the <b>budget</b>';
const QUOTE = '<script>alert(2)</script> we said 40k';

function note(seq: number, noteId: string, text = NOTE): StreamEvent {
  return {
    seq,
    type: 'companion.note',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { noteId, kind: 'question', sources: [{ kind: 'transcript', ref: 'line-3' }] },
    untrusted: {
      note: { text, source: 'companion_note', truncated: false },
      quote: { text: QUOTE, source: 'companion_note', truncated: false },
    },
  };
}

function delivery(seq: number, noteId: string, state: string, reason?: string): StreamEvent {
  return {
    seq,
    type: 'companion.state',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { step: 'delivery', noteId, state, ...(reason === undefined ? {} : { reason }) },
    untrusted: {},
  };
}

const panel = () => screen.getByRole('region', { name: 'Private notes' });
const item = (id: string) => panel().querySelector(`[data-note="${id}"]`) as HTMLElement;

describe('private notes on the live panel (S18.24)', () => {
  it('shows nothing without notes', () => {
    const { services } = renderPanel();
    push(services, [delivery(1, 'n0', 'waiting', 'no_destination')]);
    expect(screen.queryByRole('region', { name: 'Private notes' })).toBeNull();
  });

  it('renders guest text in a note as text, never HTML, and says where each note went', () => {
    const { services } = renderPanel();
    push(services, [
      note(1, 'n1'),
      delivery(2, 'n1', 'delivered'),
      note(3, 'n2', 'Not covered: the <i>timeline</i>'),
      delivery(4, 'n2', 'not_delivered', 'slack_failed'),
      note(5, 'n3', 'Fact: <a href="https://example.invalid">it is 40k</a>'),
      delivery(6, 'n3', 'waiting', 'no_destination'),
    ]);

    expect(panel().textContent).toContain(NOTE);
    expect(panel().textContent).toContain(QUOTE);
    expect(panel().querySelector('img, b, i, a, script')).toBeNull();
    expect(within(item('n1')).getByText(/transcript line-3/)).toBeTruthy();

    expect(item('n1').dataset.delivery).toBe('delivered');
    expect(item('n1').textContent).toContain('Sent to your Slack direct message.');
    expect(item('n2').dataset.delivery).toBe('not_delivered');
    expect(item('n2').textContent).toContain('Not delivered: it is here only. Slack did not take it.');
    expect(item('n3').dataset.delivery).toBe('waiting');
    expect(item('n3').textContent).toContain('Here only: no verified Slack direct message.');
  });
});
