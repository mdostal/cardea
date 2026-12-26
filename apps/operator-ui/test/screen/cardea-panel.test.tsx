// s24-ask-cardea on the call screen: the Cardea panel shows s18's notes with their delivery state (S24.45), and a
// question box above them. The question is sent with `screen.ask` without waiting; "Thinking…" shows from the
// stream's `screen.ask` and the answer from `screen.answer`, naming its lines and entries. A second question while
// one runs shows the service's refusal. The panel has no "say this" button. Invented meetings and text only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { StreamEvent } from '../../src/api/events';
import { asksOf } from '../../src/screen/asks';
import { push } from '../support/live';
import { MEETING, meetingState, note, panel, renderScreen, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

const AT = '2026-01-01T10:05:00.000Z';
const BUSY = 'Cardea is answering a question; ask again when it has answered.';

function delivery(seq: number, noteId: string, state: string): StreamEvent {
  return {
    seq,
    type: 'companion.state',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { step: 'delivery', noteId, state },
    untrusted: {},
  };
}

function asked(seq: number, askId: string, text: string): StreamEvent {
  return {
    seq,
    type: 'screen.ask',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { askId, by: 'operator' },
    untrusted: { text: { text, source: 'operator', truncated: false } },
  };
}

function answered(seq: number, askId: string, state: string, text: string, lines: number[], entries: string[] = []) {
  return {
    seq,
    type: 'screen.answer',
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data: { askId, state, lines, entries },
    untrusted: { text: { text, source: 'companion_note' as const, truncated: false } },
  } satisfies StreamEvent;
}

describe("s18's notes in the Cardea panel (S24.45)", () => {
  it('shows a note delivered to Slack with its delivery state', async () => {
    mockViewport(1920);
    const { services } = renderScreen();
    await waitFor(() => expect(panel('Cardea').textContent).toContain('not in this call'));
    push(services, [
      meetingState(1, 'sitting_in'),
      note(2, 'cn-1', 'Ask who signs off the budget'),
      delivery(3, 'cn-1', 'delivered'),
    ]);
    const row = panel('Cardea').querySelector('[data-note="cn-1"]') as HTMLElement;
    expect(row.textContent).toContain('Ask who signs off the budget');
    expect(row.getAttribute('data-delivery')).toBe('delivered');
    expect(row.textContent).toContain('Sent to your Slack direct message.');
  });
});

describe('asking Cardea from the panel (S24.40-S24.42 on the screen)', () => {
  it('sends the question without waiting, shows thinking, then the answer naming its line', async () => {
    mockViewport(1920);
    const { services, fake } = renderScreen({
      handlers: {
        'screen.ask': () => ({ ask_id: 'a1', state: 'thinking' as const, answer: null, lines: [], entries: [] }),
      },
    });
    const box = await waitFor(() => within(panel('Cardea')).getByLabelText('Ask Cardea about this call'));
    fireEvent.change(box, { target: { value: 'what did they say about the timeline?' } });
    fireEvent.click(within(panel('Cardea')).getByRole('button', { name: 'Ask' }));
    await waitFor(() =>
      expect(fake.calls.at(-1)).toEqual({
        name: 'screen.ask',
        input: { slug: 'front-desk', id: MEETING, question: 'what did they say about the timeline?', wait: false },
      }),
    );
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(''));

    push(services, [meetingState(1, 'sitting_in'), asked(2, 'a1', 'what did they say about the timeline?')]);
    const row = () => panel('Cardea').querySelector('[data-ask="a1"]') as HTMLElement;
    expect(row().getAttribute('data-state')).toBe('thinking');
    expect(row().textContent).toContain('Thinking…');
    expect(row().textContent).toContain('what did they say about the timeline?');

    push(services, [answered(3, 'a1', 'answered', 'They need the <i>pilot</i> live by March.', [2], ['b1'])]);
    expect(row().getAttribute('data-state')).toBe('answered');
    expect(row().textContent).not.toContain('Thinking…');
    // The answer is text, never markup.
    expect(row().textContent).toContain('They need the <i>pilot</i> live by March.');
    expect(row().querySelector('i')).toBeNull();
    expect(row().textContent).toContain('line 2');
    expect(row().textContent).toContain('brief 1');
  });

  it('shows "I could not find that in the call" when the answer named nothing', async () => {
    mockViewport(1920);
    const { services } = renderScreen();
    await waitFor(() => expect(panel('Cardea')).toBeTruthy());
    push(services, [
      asked(1, 'a1', 'timeline?'),
      answered(2, 'a1', 'not_found', 'I could not find that in the call', []),
    ]);
    const row = panel('Cardea').querySelector('[data-ask="a1"]') as HTMLElement;
    expect(row.getAttribute('data-state')).toBe('not_found');
    expect(row.textContent).toContain('I could not find that in the call');
  });

  it('shows the refusal when a question is already being answered, and keeps the draft', async () => {
    mockViewport(1920);
    renderScreen({
      handlers: {
        'screen.ask': () => {
          throw new OperationError('conflict', BUSY, 409);
        },
      },
    });
    const box = await waitFor(() => within(panel('Cardea')).getByLabelText('Ask Cardea about this call'));
    fireEvent.change(box, { target: { value: 'and the budget?' } });
    fireEvent.click(within(panel('Cardea')).getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(within(panel('Cardea')).getByRole('alert').textContent).toBe(BUSY));
    expect((box as HTMLInputElement).value).toBe('and the budget?');
  });

  it('has no "say this" button and caps a question at 500 characters', async () => {
    mockViewport(1920);
    const { services } = renderScreen();
    await waitFor(() => expect(panel('Cardea')).toBeTruthy());
    push(services, [asked(1, 'a1', 'timeline?'), answered(2, 'a1', 'answered', 'March.', [1])]);
    expect(within(panel('Cardea')).queryByRole('button', { name: /say/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /say this/i })).toBeNull();
    expect(within(panel('Cardea')).getByLabelText('Ask Cardea about this call').getAttribute('maxlength')).toBe('500');
  });

  it('keeps questions answered before the window opened, from screen.show', () => {
    const show = shown(
      {
        asks: [{ id: 'a1', state: 'answered', lines: [3], entries: [], at: AT }],
      },
      {
        'asks[0].question': { text: 'who signs off?', source: 'operator', truncated: false },
        'asks[0].answer': { text: 'Finance signs off.', source: 'companion_note', truncated: false },
      },
    );
    if (show.kind !== 'done') throw new Error('expected an answer');
    const asks = asksOf([answered(1, 'a2', 'failed', 'x', [])], MEETING, show);
    expect(asks.map((ask) => [ask.id, ask.state, ask.question?.text, ask.answer?.text, ask.lines])).toEqual([
      ['a1', 'answered', 'who signs off?', 'Finance signs off.', [3]],
      ['a2', 'failed', undefined, 'x', []],
    ]);
  });
});
