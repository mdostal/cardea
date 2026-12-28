// s24-listening-gate, S24.10 and S24.11 on the call screen: the Notes and Cardea panels say why the screen's steps
// do not run (not in this call, or who stopped it, in s18's words), from `screen.show` first and then the stream's
// `screen.state`. Invented meetings only.
import { waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push } from '../support/live';
import { MEETING, meetingState, panel, renderScreen, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

function screenState(seq: number, data: Record<string, unknown>): StreamEvent {
  return {
    seq,
    type: 'screen.state',
    sessionId: '',
    meetingId: MEETING,
    at: '2026-01-01T10:05:00.000Z',
    data,
    untrusted: {},
  };
}

describe('the call screen tells the gate (S24.10, S24.11)', () => {
  it('says Cardea is not in this call when screen.show says so', async () => {
    mockViewport(1920);
    renderScreen({
      answer: shown({ listening: { state: 'stopped', via: null, reason: 'not_in_call', cause: null } }),
    });
    await waitFor(() =>
      expect(panel('Notes').querySelector('[data-stopped]')?.textContent).toBe(
        'Cardea is not in this call, so no notes from it',
      ),
    );
  });

  it('says who stopped it as soon as the stream tells, and the Cardea panel says it too', async () => {
    mockViewport(1920);
    const { services } = renderScreen({
      answer: shown({ listening: { state: 'listening', via: 'sitting_in', reason: null, cause: null } }),
    });
    await waitFor(() => expect(panel('Notes').textContent).toContain('Points from Cardea'));
    expect(panel('Notes').querySelector('[data-stopped]')).toBeNull();
    push(services, [
      meetingState(1, 'sitting_in'),
      ...['points', 'ask', 'lookup'].map((step, index) =>
        screenState(2 + index, {
          step,
          state: 'stopped',
          reason: 'listening_stopped',
          cause: 'stop_recording',
          beforeSeq: 2,
        }),
      ),
    ]);
    const words =
      'Your assistant stopped listening: somebody asked it to stop recording. It hears nothing more in this meeting.';
    expect(panel('Notes').querySelector('[data-stopped]')?.textContent).toBe(words);
    expect(panel('Cardea').textContent).toContain(words);
    expect(panel('Cardea').textContent).not.toContain('Cardea is listening');
  });

  it("ignores another meeting's state", async () => {
    mockViewport(1920);
    const { services } = renderScreen({
      answer: shown({ listening: { state: 'listening', via: 'hosting', reason: null, cause: null } }),
    });
    await waitFor(() => expect(panel('Notes').textContent).toContain('Points from Cardea'));
    push(services, [
      { ...screenState(1, { step: 'points', state: 'stopped', reason: 'not_in_call' }), meetingId: 'mtg_other' },
    ]);
    expect(panel('Notes').querySelector('[data-stopped]')).toBeNull();
  });
});
