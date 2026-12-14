// The Meetings screen on its own, over the fake listener of `meetings.ts`.
import { act, screen, waitFor, within } from '@testing-library/react';
import type { StreamEvent } from '../../src/api/events';
import { MEETINGS_PATH, Meetings } from '../../src/screens/Meetings';
import { clientOf, type MeetingsServer } from './meetings';
import { fakeServices } from './render';
import { renderScreen } from './screens';

export async function renderMeetings(server: MeetingsServer) {
  const services = fakeServices({ client: clientOf(server) });
  const result = renderScreen(<Meetings />, { services, path: MEETINGS_PATH });
  await waitFor(() => {
    if (screen.queryByText('Loading meetings…')) throw new Error('still loading');
  });
  const push = (event: StreamEvent) => act(() => services.stream.push(event));
  return { ...result, services, push };
}

/** The ids of the meetings in the section with this heading, in the order shown. */
export function rowsOf(title: string): string[] {
  const section = screen.queryByRole('region', { name: new RegExp(`^${title}`) });
  if (!section) return [];
  return [...section.querySelectorAll<HTMLElement>('[data-meeting]')].map((row) => row.dataset.meeting ?? '');
}

export function card(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-meeting="${id}"]`);
  if (!found) throw new Error(`no meeting ${id}`);
  return found;
}

export const pressed = (id: string, name: string) => within(card(id)).getByRole('button', { name });
