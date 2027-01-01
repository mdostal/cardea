// "This is me" in the live view (PANT-4524): the operator points at their own tile, and the assistant goes by that voice.
// The names come from the meeting and are shown as text; without a known name the page says so.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { push, renderPanel } from '../support/live';
import { actions, clientOf, meeting, meetingState, meetingsServer } from '../support/meetings';
import { fakeServices } from '../support/render';
import { SLUG } from '../support/screens';

const bar = () => screen.getByRole('region', { name: 'Meeting' });

let seq = 9_500;
const people = (names: string[], operator?: Record<string, unknown>): StreamEvent => ({
  seq: ++seq,
  type: 'meeting.people',
  sessionId: '',
  meetingId: 'm-1',
  at: new Date().toISOString(),
  data: { people: names.length, recorders: 0, complete: true, ...(operator === undefined ? {} : { operator }) },
  untrusted: Object.fromEntries(
    names.map((text, n) => [`names[${n}]`, { text, source: 'party' as const, truncated: false }]),
  ),
});

function running() {
  const server = meetingsServer([meeting('m-1', -1, { state: 'in_meeting' })]);
  const { services } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
  push(services, [meetingState('m-1', 'in_meeting')]);
  return { server, services };
}

describe('which of them is you', () => {
  it('says when it does not know the name, and one tap tells it, without a question', async () => {
    const { server, services } = running();
    push(services, [people(['Dana Example', '<b>Sam</b>'], { sign: 'unknown', named: false })]);
    expect(within(bar()).getByText(/It does not know your name yet/)).toBeTruthy();
    expect(within(bar()).getByText('<b>Sam</b>')).toBeTruthy();
    const [first] = within(bar()).getAllByRole('button', { name: 'This is me' });
    await userEvent.click(first as HTMLElement);
    await waitFor(() => expect(actions(server)).toHaveLength(1));
    expect(actions(server)).toEqual([
      { name: 'meetings.here', input: { slug: SLUG, id: 'm-1', name: 'Dana Example' } },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks the tile that was tapped, and offers the others still', () => {
    const { services } = running();
    push(services, [people(['Dana Example', 'Sam Example'], { sign: 'confirmed', n: 0, named: true })]);
    expect(within(bar()).getByText('It knows your voice in this meeting.')).toBeTruthy();
    expect(within(bar()).getByText('You')).toBeTruthy();
    expect(within(bar()).getAllByRole('button', { name: 'This is me' })).toHaveLength(1);
  });

  it('is not there while nobody can be told apart', () => {
    const { services } = running();
    push(services, [people(['Dana Example'])]);
    expect(within(bar()).queryByRole('button', { name: 'This is me' })).toBeNull();
  });

  it('tells the operator when a voice with their name was refused lifting quiet', () => {
    const { services } = running();
    push(services, [people(['Dana Example', 'Sam Example'], { sign: 'likely', n: 0, named: true, liftRefused: true })]);
    expect(within(bar()).getByText(/A voice with your name asked it to speak again/)).toBeTruthy();
  });
});
