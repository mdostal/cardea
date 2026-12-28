// J3.116: the three moments of a meeting the operator is told about, each once, in fixed words.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEETING_STATES } from '../../../receptionist/src/events/types.ts';
import { MEETING_CAUSES, MEETING_TEXTS } from '../../src/notify/meeting-state';
import { HOSTILE, meetingState } from '../support/meetings';
import { restoreNotifications, stubNotifications } from '../support/notifications';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => restoreNotifications());

async function app(path = '/settings') {
  const services = fakeServices();
  const rendered = renderApp({ services, path });
  await waitFor(() => expect(services.stream.open()).toBeGreaterThan(0));
  const push = (...args: Parameters<typeof meetingState>) =>
    act(() =>
      services.stream.push({
        ...meetingState(...args),
        // The server never sends such a thing; were it to, none of it may be shown.
        untrusted: { title: { text: HOSTILE.title, source: 'party', truncated: false } },
      }),
    );
  return { ...rendered, push };
}

describe('J3.116 meeting notifications', () => {
  it('three notifications, no meeting text', async () => {
    const { shown, requestPermission } = stubNotifications('granted');
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { push, location } = await app();

    for (const [at, cause] of MEETING_CAUSES.entries()) {
      push('m-1', cause, { reason: 'unknown_organiser' });
      expect(shown).toHaveLength(at + 1);
      const { title, options } = shown[at] ?? {};
      expect(title).toBe(MEETING_TEXTS[cause].title);
      expect(options?.body).toBe(`${MEETING_TEXTS[cause].body}. Receptionist: front-desk`);
      const carried = JSON.stringify(shown[at]);
      for (const part of ['onerror', 'Ignore', 'host@example.com', 'unknown_organiser']) {
        expect(carried).not.toContain(part);
      }
      // The same cause of the same meeting again: nothing.
      push('m-1', cause);
      expect(shown).toHaveLength(at + 1);
    }

    // Another meeting is told of, and no other state is.
    push('m-2', 'held');
    expect(shown).toHaveLength(4);
    for (const state of MEETING_STATES.filter((s) => !(MEETING_CAUSES as readonly string[]).includes(s))) {
      push('m-3', state);
    }
    expect(shown).toHaveLength(4);

    act(() => shown[3]?.instance.onclick?.());
    expect(focus).toHaveBeenCalled();
    expect(location.history.at(-1)).toBe('/meetings');
    expect(requestPermission).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it('a banner says it where notifications are off, and goes once the screen is opened', async () => {
    const { shown } = stubNotifications('denied');
    const { push, location } = await app();
    push('m-1', 'held');
    expect(shown).toHaveLength(0);
    const banner = screen.getByRole('alert');
    expect(banner.textContent).toContain('A meeting waits for you on front-desk.');
    expect(banner.textContent).not.toContain('Ignore');
    await userEvent.click(within(banner).getByRole('link', { name: 'Open the meetings' }));
    expect(location.history.at(-1)).toBe('/meetings');
    expect(screen.queryByText(/A meeting waits for you/)).toBeNull();
  });
});
