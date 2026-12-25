// s24-screen-shell, S24.01 to S24.03: the call screen's overview and band from events that exist. Who is on comes
// from `meeting.people` (recorders apart, the assistant marked as AI), the time left from the meeting's times on a
// fake clock, and a name full of markup stays text. Invented meetings and names only.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { peopleText, timeText } from '../../src/screen/overview';
import { push } from '../support/live';
import { ENDS, meetingState, note, panel, people, renderScreen, STARTS, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

const band = () => screen.getByRole('banner');
const names = () =>
  within(panel('Overview'))
    .queryAllByRole('listitem')
    .map((li) => li.textContent ?? '');

describe('the overview (S24.01)', () => {
  it('lists who is on, recorders apart, marks the assistant as AI, and follows a leave', async () => {
    const { services } = renderScreen();
    await waitFor(() => expect(band().textContent).toContain('Quarterly check-in'));
    push(services, [
      meetingState(1, 'joining'),
      meetingState(2, 'sitting_in'),
      people(3, ['Ada Example', 'Bo Example', 'Cy Example'], { recorders: 1 }),
    ]);

    expect(names()).toHaveLength(3);
    expect(names()[0]).toContain('Ada Example');
    expect(panel('Overview').querySelectorAll('.untrusted')).toHaveLength(4); // three names and the purpose
    expect(panel('Overview').querySelector('[data-recorders]')?.textContent).toBe('1 recorder');
    expect(panel('Overview').querySelector('[data-assistant]')?.textContent).toContain('AI, listening');
    expect(band().querySelector('[data-people]')?.textContent).toBe('3 people, 1 recorder');

    push(services, [people(4, ['Ada Example', 'Cy Example'], { recorders: 1 })]);
    expect(names()).toHaveLength(2);
    expect(names().join(' ')).not.toContain('Bo Example');
    expect(band().querySelector('[data-people]')?.textContent).toBe('2 people, 1 recorder');
  });

  it('starts from what screen.show saw, and counts the names it could not read', async () => {
    renderScreen({
      answer: shown(
        {
          people: { count: 2, recorders: 0, complete: false, at: STARTS },
          purpose_from: 'none',
        },
        { 'people.names[0]': { text: 'Dee Example', source: 'party', truncated: false } },
      ),
    });
    await waitFor(() => expect(names()).toHaveLength(1));
    expect(panel('Overview').textContent).toContain('1 more, name not read');
  });

  it('shows "No purpose given" without a title, and the Cardea panel says when Cardea is not in the call', async () => {
    const answer = shown({ purpose_from: 'none' });
    delete (answer as { untrusted: Record<string, unknown> }).untrusted.purpose;
    mockViewport(1920);
    renderScreen({ answer });
    await waitFor(() => expect(band().textContent).toContain('No purpose given'));
    expect(panel('Cardea').textContent).toContain('Cardea is not in this call, so no notes from it');
    expect(band().querySelector('[data-people]')?.textContent).toBe('Nobody seen yet');
  });

  it("shows Cardea's private notes for this meeting only, earlier ones included", async () => {
    mockViewport(1920);
    const { services } = renderScreen({
      answer: shown(
        { notes: [{ id: 'n0', kind: 'fact', note: null, at: STARTS }] },
        { 'notes[0].note': { text: 'Earlier: the budget is open', source: 'companion_note', truncated: false } },
      ),
    });
    await waitFor(() => expect(panel('Cardea').textContent).toContain('Earlier: the budget is open'));
    push(services, [
      meetingState(1, 'sitting_in'),
      note(2, 'n1', 'Ask about the second invoice'),
      { ...note(3, 'n2', 'Another meeting'), meetingId: 'mtg_other' },
    ]);
    expect(panel('Cardea').textContent).toContain('Ask about the second invoice');
    expect(panel('Cardea').textContent).not.toContain('Another meeting');
  });
});

describe('the time left (S24.02)', () => {
  const at = (iso: string) => Date.parse(iso);

  it('counts down to the end, then says by how much it is over', () => {
    expect(timeText(at('2026-01-01T10:05:00.000Z'), STARTS, ENDS)).toBe('25 min left');
    expect(timeText(at('2026-01-01T10:29:30.000Z'), STARTS, ENDS)).toBe('1 min left');
    expect(timeText(at('2026-01-01T10:42:00.000Z'), STARTS, ENDS)).toBe('Over by 12 min');
    expect(timeText(at('2026-01-01T09:50:00.000Z'), STARTS, ENDS)).toBe('Starts in 10 min');
  });

  it('shows the time since the start when no end is known', () => {
    expect(timeText(at('2026-01-01T11:15:00.000Z'), STARTS, null)).toBe('1 h 15 min since the start');
    expect(timeText(at('2026-01-01T11:15:00.000Z'), 'not a time', null)).toBe('No times known');
  });

  it('puts it in the band as a timer on the clock it is given, not a live region', async () => {
    let now = at('2026-01-01T10:20:00.000Z');
    renderScreen({ now: () => now });
    const timer = await screen.findByRole('timer', { name: 'Time' });
    await waitFor(() => expect(timer.textContent).toBe('10 min left'));
    expect(timer.closest('[aria-live]')).toBeNull();
    now = at('2026-01-01T10:33:00.000Z');
    await waitFor(() => expect(timer.textContent).toBe('Over by 3 min'), { timeout: 3000 });
  });

  it('counts people with recorders apart', () => {
    expect(peopleText({ names: [], count: 4, recorders: 1, complete: true })).toBe('3 people, 1 recorder');
    expect(peopleText({ names: [], count: 1, recorders: 0, complete: true })).toBe('1 person');
    expect(peopleText(null)).toBe('Nobody seen yet');
  });
});

describe('outside text stays text (S24.03)', () => {
  it('renders a name with markup as text, never as an element', async () => {
    const { services } = renderScreen();
    await screen.findByRole('timer', { name: 'Time' });
    const hostile = 'Eve <img src=x onerror=alert(1)>';
    push(services, [people(1, [hostile])]);
    expect(names()[0]).toContain(hostile);
    expect(document.querySelector('main img, main script')).toBeNull();
  });
});
