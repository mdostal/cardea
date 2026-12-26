// s24-points on the call screen: Cardea's quick points with Hide and Pin (`screen.point.hide`, `.pin`), the agreed
// and open list naming each line, the names and sites heard, and the band's spend line, "Notes and answers: 12¢ of
// 40¢ so far". At the spend limit Notes says the model steps stopped; the gate still reads as listening. Outside
// text is shown as text, never as markup. Invented meetings only.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { spendText } from '../../src/screen/points';
import { push } from '../support/live';
import { MEETING, panel, renderScreen, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

const AT = '2026-01-01T10:05:00.000Z';

function screenEvent(seq: number, type: string, data: Record<string, unknown>, text?: string): StreamEvent {
  return {
    seq,
    type,
    sessionId: '',
    meetingId: MEETING,
    at: AT,
    data,
    untrusted:
      text === undefined
        ? {}
        : { text: { text, source: type === 'screen.candidate' ? 'party' : 'companion_note', truncated: false } },
  };
}

const LISTENING = { state: 'listening', via: 'sitting_in', reason: null, cause: null } as const;

describe('the points on the call screen (s24-points)', () => {
  it('lists points, pinned first, and hides or pins one through its operation', async () => {
    mockViewport(1920);
    const { services, fake } = renderScreen({
      answer: shown({ listening: LISTENING }),
      handlers: {
        'screen.point.hide': (input) => ({ point: input.point, hidden: input.undo !== true, pinned: false }),
        'screen.point.pin': (input) => ({ point: input.point, hidden: false, pinned: input.undo !== true }),
      },
    });
    await waitFor(() => expect(panel('Notes').textContent).toContain('Points from Cardea'));
    push(services, [
      screenEvent(1, 'screen.point', { pointId: 'p1', lines: [1] }, 'They want the pilot in March'),
      screenEvent(2, 'screen.point', { pointId: 'p2', lines: [2] }, '<b>Budget</b> is set by finance'),
    ]);
    const rows = () =>
      [...panel('Notes').querySelectorAll('[data-point]')].map((row) => row.getAttribute('data-point'));
    expect(rows()).toEqual(['p1', 'p2']);
    // Outside text is text: the tags show as written, no markup is made.
    expect(panel('Notes').textContent).toContain('<b>Budget</b> is set by finance');
    expect(panel('Notes').querySelector('b')).toBeNull();
    expect(panel('Notes').textContent).toContain('line 2');

    const p2 = panel('Notes').querySelector('[data-point="p2"]') as HTMLElement;
    fireEvent.click(p2.querySelector('button[aria-pressed="false"]:last-of-type') as HTMLElement);
    await waitFor(() => expect(rows()).toEqual(['p2', 'p1']));
    expect(fake.calls.at(-1)).toEqual({
      name: 'screen.point.pin',
      input: { slug: 'front-desk', id: MEETING, point: 'p2', undo: false },
    });

    const p1 = panel('Notes').querySelector('[data-point="p1"]') as HTMLElement;
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide' }).find((b) => p1.contains(b)) as HTMLElement);
    await waitFor(() => expect(p1.getAttribute('data-hidden')).toBe('true'));
    expect(p1.textContent).toContain('Hidden point');
    expect(p1.textContent).not.toContain('pilot in March');
    expect(fake.calls.at(-1)?.name).toBe('screen.point.hide');

    // Another screen's change on the stream wins over what this one was answered.
    push(services, [screenEvent(3, 'screen.point', { pointId: 'p1', lines: [1], hidden: false, pinned: false })]);
    await waitFor(() => expect(p1.getAttribute('data-hidden')).toBe('false'));
    expect(p1.textContent).toContain('pilot in March');
  });

  it('shows the agreed and open list with lines, and moves an item rather than doubling it', async () => {
    mockViewport(1920);
    const { services } = renderScreen({ answer: shown({ listening: LISTENING }) });
    await waitFor(() => expect(panel('Overview').textContent).toContain('Agreed and still open'));
    push(services, [
      screenEvent(1, 'screen.agenda', { itemId: 'i1', kind: 'agreed', change: 'added', lines: [1] }, 'A pilot'),
      screenEvent(2, 'screen.agenda', { itemId: 'i2', kind: 'open', change: 'added', lines: [2] }, 'Pricing'),
    ]);
    const list = (name: string) =>
      // Each item reads after UntrustedText's label for whoever wrote it.
      [...(screen.queryByRole('list', { name })?.querySelectorAll('li') ?? [])].map((li) =>
        (li.textContent ?? '').replace(/^.*for you only: /, ''),
      );
    expect(list('Agreed')).toEqual(['A pilot line 1']);
    expect(list('Still open')).toEqual(['Pricing line 2']);
    push(services, [
      screenEvent(3, 'screen.agenda', { itemId: 'i2', kind: 'agreed', change: 'moved', lines: [2, 6] }, 'Pricing'),
    ]);
    expect(list('Agreed')).toEqual(['A pilot line 1', 'Pricing lines 2 and 6']);
    expect(list('Still open')).toEqual([]);
    push(services, [screenEvent(4, 'screen.agenda', { itemId: 'i1', kind: 'agreed', change: 'dropped', lines: [] })]);
    expect(list('Agreed')).toEqual(['Pricing lines 2 and 6']);
  });

  it('lists the names and sites heard under Research', async () => {
    mockViewport(1920);
    const { services } = renderScreen({ answer: shown({ listening: LISTENING }) });
    await waitFor(() => expect(panel('Research').textContent).toContain('No brief'));
    push(services, [screenEvent(1, 'screen.candidate', { candidateId: 'c1', lines: [3] }, 'example-studio.test')]);
    expect(panel('Research').textContent).toContain('example-studio.test');
    expect(panel('Research').textContent).toContain('line 3');
  });

  it('reads what screen.show saw before the window opened, from untrusted only', async () => {
    mockViewport(1920);
    renderScreen({
      answer: shown(
        {
          listening: LISTENING,
          points: [{ id: 'p1', lines: [1], hidden: false, pinned: true, at: AT }],
          agenda: [{ id: 'i1', kind: 'open', lines: [2], at: AT }],
          candidates: [],
          spend: { spent_cents: 12, limit_cents: 40, stopped: false },
        },
        {
          'points[0].text': { text: 'They want the pilot in March', source: 'companion_note', truncated: false },
          'agenda[0].text': { text: 'Who hosts the kickoff', source: 'companion_note', truncated: false },
        },
      ),
    });
    await waitFor(() => expect(panel('Notes').textContent).toContain('They want the pilot in March'));
    expect(panel('Notes').querySelector('[data-point="p1"]')?.getAttribute('data-pinned')).toBe('true');
    expect(panel('Overview').textContent).toContain('Who hosts the kickoff');
    expect(document.querySelector('[data-spend]')?.textContent).toBe('Notes and answers: 12¢ of 40¢ so far');
  });

  it('shows the spend on the band, and at the limit says the steps stopped while the gate still listens', async () => {
    mockViewport(1920);
    const { services, fake } = renderScreen({
      answer: shown({ listening: LISTENING }),
      handlers: {
        'screen.note.add': (input) => ({
          kind: 'done',
          data: { note: { id: 'note_1', pinned: false, created_at: AT, edited_at: null }, live: true },
          untrusted: { 'note.text': { text: input.text, source: 'operator', truncated: false } },
        }),
      },
    });
    await waitFor(() => expect(document.querySelector('[data-spend]')?.textContent).toBe(spendText(null)));
    push(services, [
      screenEvent(1, 'screen.state', { step: 'points', state: 'running', spentCents: 24, limitCents: 40 }),
    ]);
    expect(document.querySelector('[data-spend]')?.textContent).toBe('Notes and answers: 24¢ of 40¢ so far');
    push(
      services,
      ['points', 'ask', 'lookup'].map((step, index) =>
        screenEvent(2 + index, 'screen.state', {
          step,
          state: 'stopped',
          reason: 'spend_limit',
          spentCents: 48,
          limitCents: 40,
        }),
      ),
    );
    expect(document.querySelector('[data-spend]')?.textContent).toBe(
      'Notes and answers: 48¢ of 40¢ so far, limit reached',
    );
    expect(panel('Notes').querySelector('[data-spend-stopped]')?.textContent).toContain('Your own notes still work');
    // The spend stop is not the gate: nothing says Cardea stopped listening.
    expect(panel('Notes').querySelector('[data-stopped]')).toBeNull();
    // A drop or a step's running figure later does not undo the stop.
    push(services, [
      screenEvent(5, 'screen.state', { step: 'points', state: 'running', dropped: 'point', dropReason: 'stale' }),
    ]);
    expect(panel('Notes').querySelector('[data-spend-stopped]')).not.toBeNull();

    // The operator's own notes (screen.note.add) still work at the limit, beside Cardea's points.
    push(services, [screenEvent(6, 'screen.point', { pointId: 'p1', lines: [1] }, 'They want the pilot in March')]);
    const box = within(panel('Notes')).getByRole('textbox', { name: 'Add a note' });
    fireEvent.change(box, { target: { value: 'Ask about the onboarding timeline' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(panel('Notes').textContent).toContain('Ask about the onboarding timeline'));
    expect(fake.calls.find((call) => call.name === 'screen.note.add')?.input).toEqual({
      slug: 'front-desk',
      id: MEETING,
      text: 'Ask about the onboarding timeline',
    });
    expect(panel('Notes').querySelector('[data-point="p1"]')).not.toBeNull();
    expect(panel('Notes').querySelector('[data-spend-stopped]')).not.toBeNull();
  });
});
