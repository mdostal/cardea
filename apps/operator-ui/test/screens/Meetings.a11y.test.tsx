// J3.118: the Meetings screen and the meeting on the live panel with the keyboard alone, narrow and wide:
// every control is reached and has a name, the focus is never lost, and a state is always words.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { actions, clientOf, meeting, meetingState, meetingsServer, sessionStarted } from '../support/meetings';
import { card, pressed, rowsOf } from '../support/meetings-screen';
import { fakeServices, renderApp } from '../support/render';

/** What an accessibility checker would report here: names, labels, ids, headings and live regions. */
function problems(root: HTMLElement): string[] {
  const found: string[] = [];
  const name = (element: Element) =>
    element.getAttribute('aria-label') ||
    (element.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .map((id) => (id ? (document.getElementById(id)?.textContent ?? '') : ''))
      .join('') ||
    (element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
      ? [...(element.labels ?? [])].map((label) => label.textContent).join('')
      : element.textContent);
  for (const element of root.querySelectorAll('button, a, input, select, textarea, form, [role], section')) {
    if (!name(element)?.trim()) found.push(`no name: ${element.outerHTML.slice(0, 120)}`);
  }
  const ids = [...root.querySelectorAll('[id]')].map(({ id }) => id);
  for (const id of ids) if (ids.filter((other) => other === id).length > 1) found.push(`id twice: ${id}`);
  for (const attribute of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
    for (const element of root.querySelectorAll(`[${attribute}]`)) {
      for (const id of (element.getAttribute(attribute) ?? '').split(' ')) {
        if (!document.getElementById(id)) found.push(`${attribute} names nothing: ${id}`);
      }
    }
  }
  if (root.querySelectorAll('h1').length !== 1) found.push('not one h1');
  // A list item is read with its row; only what happens is announced.
  if (root.querySelector('li [role="status"]')) found.push('a row announces itself');
  return found;
}

const tabTo = async (user: ReturnType<typeof userEvent.setup>, wanted: () => HTMLElement) => {
  for (let i = 0; i < 80; i++) {
    if (document.activeElement === wanted()) return;
    await user.tab();
  }
  throw new Error('not reached with Tab');
};

describe('J3.118 meetings with the keyboard', () => {
  it('usable by keyboard and screen reader', async () => {
    for (const width of [380, 1200]) {
      const user = userEvent.setup();
      const server = meetingsServer([
        meeting('m-1', 30, { reason: 'unknown_organiser' }),
        meeting('m-2', 90, { state: 'scheduled' }),
        meeting('m-3', -5, { state: 'in_meeting' }),
        meeting('m-4', -90, { state: 'failed', reason: 'locked' }),
      ]);
      const services = fakeServices({ client: clientOf(server) });
      const app = renderApp({ path: '/meetings', services, width });
      await waitFor(() => expect(rowsOf('Held')).toEqual(['m-1']));
      const root = app.container;
      expect(problems(root), `${width}`).toEqual([]);

      // Each state is words, with an icon, and never a colour alone.
      for (const row of root.querySelectorAll('[data-meeting]')) {
        expect(row.querySelector('.status')?.textContent?.trim().length).toBeGreaterThan(3);
        expect(row.querySelector('.status svg')?.getAttribute('aria-hidden')).toBe('true');
      }

      // Approve with Tab and Enter alone. The button goes with its row; the focus is on what happened.
      await tabTo(user, () => pressed('m-1', 'Approve'));
      expect(
        document.getElementById(pressed('m-1', 'Approve').getAttribute('aria-describedby') ?? '')?.textContent,
      ).toContain('Zoom');
      await user.keyboard('{Enter}');
      const sheet = await screen.findByRole('alertdialog');
      expect(sheet.contains(document.activeElement)).toBe(true);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(rowsOf('Upcoming')).toEqual(['m-1', 'm-2']));
      await waitFor(() => expect(document.activeElement?.textContent).toContain('Approved'));

      // Every other action is reached too.
      for (const [id, label] of [
        ['m-1', 'Decline'],
        ['m-3', 'Open the meeting'],
        ['m-3', 'I am in it, leave'],
        ['m-3', 'Leave'],
        ['m-4', 'Details'],
      ] as const) {
        await tabTo(user, () => pressed(id, label));
      }
      await user.keyboard('{Enter}');
      await waitFor(() => expect(within(card('m-4')).getByRole('list', { name: 'History' })).toBeTruthy());
      expect(pressed('m-4', 'Details').getAttribute('aria-expanded')).toBe('true');
      await tabTo(user, () => screen.getByRole('textbox', { name: 'Meeting link, or number and digits' }));

      // The meeting on the live panel (Meetings is its own entry now, PANT-3659, so through its own row).
      await user.click(screen.getByRole('link', { name: 'Follow it live' }));
      act(() => services.stream.push(meetingState('m-3', 'in_meeting')));
      act(() => services.stream.push(sessionStarted('s-1')));
      await waitFor(() => expect(screen.getByRole('region', { name: 'Meeting' }).textContent).toContain('Zoom'));
      expect(problems(root), `${width} live`).toEqual([]);
      await tabTo(user, () =>
        within(screen.getByRole('region', { name: 'Meeting' })).getByRole('button', { name: 'Leave' }),
      );
      await user.keyboard('{Enter}');
      await waitFor(() => expect(actions(server).at(-1)?.name).toBe('meetings.leave'));
      app.unmount();
    }
  });
});
