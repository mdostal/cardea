import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { push, renderPanel, transcript } from '../support/live';
import { NO_FIT_MESSAGE } from '../support/recorded';
import { fakeServices } from '../support/render';

/** happy-dom does no layout: give the log a size so scrolling means something. */
function layout(log: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
  let top = 0;
  Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => sizes.scrollHeight });
  Object.defineProperty(log, 'clientHeight', { configurable: true, get: () => sizes.clientHeight });
  Object.defineProperty(log, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
    },
  });
}

describe('UI.41 accessibility', () => {
  it('transcript is an accessible log', async () => {
    const { services } = renderPanel();
    const lines = NO_FIT_MESSAGE.filter((event) => event.seq <= 7);
    push(services, lines);

    const log = transcript();
    expect(log.tagName).toBe('OL');
    expect(log.getAttribute('role')).toBe('log');
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('timer', { name: 'Call time' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Live' })).toBeTruthy();

    // Following: a new line scrolls the log to the end.
    const sizes = { scrollHeight: 1000, clientHeight: 200 };
    layout(log, sizes);
    sizes.scrollHeight = 1100;
    push(
      services,
      NO_FIT_MESSAGE.filter((event) => event.seq === 8),
    );
    expect(log.scrollTop).toBe(900);
    expect(screen.queryByRole('button', { name: 'New lines' })).toBeNull();

    // Scrolled up: new lines do not move the log; a button offers them.
    act(() => {
      log.scrollTop = 100;
      fireEvent.scroll(log);
    });
    sizes.scrollHeight = 1200;
    push(
      services,
      NO_FIT_MESSAGE.filter((event) => event.seq === 9),
    );
    expect(log.scrollTop).toBe(100);
    const button = screen.getByRole('button', { name: 'New lines' });

    await userEvent.click(button);
    expect(log.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: 'New lines' })).toBeNull();
  });

  it('quiet when no call is in progress, with the last call', async () => {
    const { client } = createFakeClient({
      ...defaultHandlers(),
      'calls.list': () => ({
        calls: [
          {
            id: 'call-1',
            started_at: '2026-12-12T09:00:00.000Z',
            ended_at: '2026-12-12T09:02:00.000Z',
            outcome: { kind: 'message_taken', why: 'no_fit' },
          },
        ],
      }),
    });
    renderPanel({ services: fakeServices({ client }) });
    expect(screen.getByRole('heading', { name: 'Quiet' })).toBeTruthy();
    expect(await screen.findByText(/^Last call .*: message taken\.$/)).toBeTruthy();
    expect(screen.queryByRole('log')).toBeNull();
  });
});
