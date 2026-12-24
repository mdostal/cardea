// J3.112: what an invitation says is text wherever it is shown, and the way in is shown nowhere.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { push, renderPanel } from '../support/live';
import {
  clientOf,
  DIGITS,
  HOSTILE,
  MARKER,
  meeting,
  meetingState,
  meetingsServer,
  NUMBER,
  sessionStarted,
} from '../support/meetings';
import { card, pressed, renderMeetings } from '../support/meetings-screen';
import { fakeServices } from '../support/render';

afterEach(() => vi.restoreAllMocks());

function expectTextOnly(root: HTMLElement) {
  expect(root.textContent).toContain(HOSTILE.title);
  expect(root.textContent).toContain(HOSTILE.organiser);
  expect(root.querySelectorAll('img, script, iframe, a[href*="evil"]')).toHaveLength(0);
  for (const block of root.querySelectorAll('.untrusted')) {
    // The tag's own icon is the only element next to the text.
    expect(block.querySelectorAll('a, img, script')).toHaveLength(0);
    expect(block.querySelector('.tag')?.textContent).toBeTruthy();
    expect(block.querySelector('.visually-hidden')?.textContent).toMatch(/(said|written|typed|translated) by/i);
  }
}

describe('J3.112 text from an invitation', () => {
  it('outside text is text', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const server = meetingsServer([meeting('m-1', 30), meeting('m-2', -5, { state: 'in_meeting' })], {
      'm-1': HOSTILE,
      'm-2': HOSTILE,
    });

    // The list, then the detail.
    const list = await renderMeetings(server);
    expectTextOnly(card('m-1'));
    await userEvent.click(pressed('m-1', 'Details'));
    await waitFor(() => expect(within(card('m-1')).getByRole('list', { name: 'History' })).toBeTruthy());
    const details = document.getElementById(pressed('m-1', 'Details').getAttribute('aria-controls') ?? '');
    expectTextOnly(details as HTMLElement);
    list.unmount();

    // The live panel.
    const { services } = renderPanel({ services: fakeServices({ client: clientOf(server) }) });
    push(services, [meetingState('m-2', 'in_meeting'), sessionStarted('s-1')]);
    const bar = screen.getByRole('region', { name: 'Meeting' });
    await waitFor(() => expectTextOnly(bar));
    expect(fetched).not.toHaveBeenCalled();
  });

  it('opens the way in without showing or keeping it', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const server = meetingsServer([meeting('m-1', 30), meeting('m-2', 40, { way_in: 'dial_in' })]);
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Open the meeting'));
    expect(await screen.findByText('The meeting opens in a new tab.')).toBeTruthy();
    expect(open.mock.calls[0]?.[0]).toContain(MARKER);
    expect(open.mock.calls[0]?.slice(1)).toEqual(['_blank', 'noopener,noreferrer']);

    await userEvent.click(pressed('m-2', 'Open the meeting'));
    expect(await screen.findByText(/went to the phone app/)).toBeTruthy();
    expect(open.mock.calls[1]).toEqual([`tel:${NUMBER},,${encodeURIComponent(DIGITS)}`, '_self']);

    for (const kept of [document.documentElement.outerHTML, JSON.stringify({ ...localStorage, ...sessionStorage })]) {
      for (const part of [MARKER, NUMBER, DIGITS]) expect(kept).not.toContain(part);
    }
  });

  it('opens no address that is not https, whatever the answer says', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const server = meetingsServer([meeting('m-1', 30)]);
    const fetch = server.fetch;
    server.fetch = (async (url: string, init: RequestInit) =>
      String(url).endsWith('meetings.open')
        ? new Response(
            JSON.stringify({
              data: { id: 'm-1' },
              untrusted: { link: { text: 'javascript:alert(1)', source: 'party', truncated: false } },
            }),
          )
        : fetch(url, init)) as typeof globalThis.fetch;
    await renderMeetings(server);
    await userEvent.click(pressed('m-1', 'Open the meeting'));
    expect(await screen.findByText(/Its link is gone/)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });
});
