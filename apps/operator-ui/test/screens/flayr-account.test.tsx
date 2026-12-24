// s20-flayr-link: "Link Flayr" on the Characters screen shows Flayr's code, opens its link page and follows the
// link until Cardea has stored the key; the page never sees the key. Unlinking from a browser waits for approval.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FlayrLinkState } from '../../src/api/person';
import { FLAYR_POLL_MS } from '../../src/screens/FlayrAccount';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LINK = 'https://flayr.example/link?code=ABCD-EFGH';

function handlers(linked: boolean): Handlers {
  return {
    ...defaultHandlers(),
    'assistants.list': () => ({ assistants: [] }),
    'character.flayr.status': () => ({ linked, base_url: 'https://flayr.example' }),
    'character.flayr.unlink': () => ({
      kind: 'pending_approval',
      approval: { id: 'ap_example', summary: "Unlink this install's Flayr account", expires_at: '' },
      untrusted: {},
    }),
  };
}

async function linkWith(states: FlayrLinkState[]) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  const flayrLinkState = vi.fn(async () => states.shift() ?? 'waiting');
  const { client } = createFakeClient(handlers(false));
  renderApp({ path: '/characters', services: fakeServices({ client, person: { flayrLinkState } }) });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByRole('button', { name: 'Link Flayr' }));
  expect(await within(account).findByText('ABCD-EFGH')).toBeTruthy();
  return { account, open, flayrLinkState };
}

it('shows the code, opens Flayr link page, and says linked once Cardea stored the key', async () => {
  const { account, open, flayrLinkState } = await linkWith(['waiting', 'linked']);
  expect(open).toHaveBeenCalledWith(LINK, '_blank', 'noopener,noreferrer');
  expect(within(account).getByRole('link', { name: "Open Flayr's link page" }).getAttribute('href')).toBe(LINK);

  await act(() => vi.advanceTimersByTimeAsync(FLAYR_POLL_MS));
  expect(within(account).getByText('ABCD-EFGH')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(FLAYR_POLL_MS));
  expect(await within(account).findByText(/^Linked\. The Flayr key is stored/)).toBeTruthy();
  expect(flayrLinkState).toHaveBeenCalledWith('example-link-id-0000');
  expect(within(account).getByRole('button', { name: 'Unlink Flayr' })).toBeTruthy();
});

it('a code that runs out says nothing was stored and offers the link again', async () => {
  const { account } = await linkWith(['expired']);
  await act(() => vi.advanceTimersByTimeAsync(FLAYR_POLL_MS));
  expect(await within(account).findByText(/code ran out .* Nothing was stored/)).toBeTruthy();
  expect(within(account).getByRole('button', { name: 'Link Flayr' })).toBeTruthy();
  expect(within(account).getByText('Use a key instead')).toBeTruthy();
});

it('unlinking from the browser waits for approval', async () => {
  const { client, calls } = createFakeClient(handlers(true));
  renderApp({ path: '/characters', services: fakeServices({ client }) });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByRole('button', { name: 'Unlink Flayr' }));
  expect(await within(account).findByText('Unlinking waits for approval on the Approvals screen.')).toBeTruthy();
  expect(calls.map((call) => call.name)).toContain('character.flayr.unlink');
});
