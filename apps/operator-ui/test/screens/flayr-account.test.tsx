// s20-flayr-link: "Link Flayr" on the Characters screen shows Flayr's code, opens its link page and follows the
// link until Cardea has stored the key; the page never sees the key. Unlinking from a browser waits for approval.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { FlayrLinkState, PersonClient } from '../../src/api/person';
import { FLAYR_POLL_MS, NOTHING_LINKED } from '../../src/screens/FlayrAccount';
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

// PANT-3649: unlinking when nothing was linked names the page's button, not the terminal's command.
it('unlinking with nothing linked names Link Flayr, not a command', async () => {
  const { client } = createFakeClient({
    ...handlers(true),
    'character.flayr.unlink': () => ({ unlinked: false, revoked: false, next: 'cardea character flayr link' }),
  });
  renderApp({ path: '/characters', services: fakeServices({ client }) });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByRole('button', { name: 'Unlink Flayr' }));
  expect(await within(account).findByText(NOTHING_LINKED)).toBeTruthy();
  expect(account.textContent).not.toContain('cardea ');
});

// PANT-3536: while Flayr cannot start links, a signed-in person pastes a read key on the page.
function keyed(person: Partial<PersonClient>, characters = [{ id: 'one', name: 'Example One' }]) {
  const { client, calls } = createFakeClient({
    ...handlers(false),
    'character.flayr.list': () => ({ characters, next: '' }),
  });
  renderApp({ path: '/characters', services: fakeServices({ client, person }) });
  return calls;
}

it('a 404 from Flayr says it cannot start links and opens the key field, with no "try again"', async () => {
  const startFlayrLink = vi.fn(async () => {
    throw new OperationError('invalid_input', 'Flayr cannot start links yet. Paste a read key instead.', 400);
  });
  keyed({ startFlayrLink });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByRole('button', { name: 'Link Flayr' }));
  expect(await within(account).findByText('Flayr cannot start links yet. Paste a read key instead.')).toBeTruthy();
  expect(within(account).queryByText(/try again/i)).toBeNull();
  const details = within(account).getByText('Use a key instead').closest('details');
  expect(details?.open).toBe(true);
  expect(within(account).getByRole('link', { name: "Flayr's developer page" }).getAttribute('href')).toBe(
    'https://flayr.social/developers',
  );
  expect(within(account).getByRole('button', { name: 'Link Flayr' })).toBeTruthy();
});

it('a pasted key connects, says how many characters it read, forgets the key and opens the character list', async () => {
  const giveFlayrKey = vi.fn(async () => ({ stored: true as const, characters: 7 }));
  const calls = keyed({ giveFlayrKey });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByText('Use a key instead'));
  const field = within(account).getByLabelText('Flayr read key') as HTMLInputElement;
  expect(field.type).toBe('password');
  fireEvent.change(field, { target: { value: ' example-read-key ' } });
  fireEvent.click(within(account).getByRole('button', { name: 'Connect' }));

  expect(await within(account).findByText('Connected, 7 faces')).toBeTruthy();
  expect(giveFlayrKey).toHaveBeenCalledWith('example-read-key', false);
  expect(await screen.findByRole('region', { name: 'Add from Flayr' })).toBeTruthy();
  expect(calls.map((call) => call.name)).toContain('character.flayr.list');
  expect(document.body.innerHTML).not.toContain('example-read-key');
});

it('a key that can do more than read is named plainly; the person goes on or makes a narrower one', async () => {
  const giveFlayrKey = vi.fn(async (_key: string, wide?: boolean) =>
    wide === true
      ? { stored: true as const, characters: 1 }
      : { stored: false as const, wide: true as const, scopes: ['read', 'write'] },
  );
  keyed({ giveFlayrKey });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByText('Use a key instead'));
  fireEvent.change(within(account).getByLabelText('Flayr read key'), { target: { value: 'example-wide-key' } });
  fireEvent.click(within(account).getByRole('button', { name: 'Connect' }));

  expect(await within(account).findByText(/can do more than read \(read, write\)/)).toBeTruthy();
  expect(within(account).getByRole('button', { name: 'Make a narrower key' })).toBeTruthy();
  fireEvent.click(within(account).getByRole('button', { name: 'Use this key anyway' }));
  expect(await within(account).findByText('Connected, 1 face')).toBeTruthy();
  expect(giveFlayrKey).toHaveBeenLastCalledWith('example-wide-key', true);
});

it('a refused key is said in Cardea words and the field stays for another try', async () => {
  const giveFlayrKey = vi.fn(async () => {
    throw new OperationError('invalid_input', 'Flayr refused this key, so nothing was stored.', 400);
  });
  keyed({ giveFlayrKey });
  const account = await screen.findByRole('region', { name: 'Flayr account' });
  fireEvent.click(within(account).getByText('Use a key instead'));
  fireEvent.change(within(account).getByLabelText('Flayr read key'), { target: { value: 'example-bad-key' } });
  fireEvent.click(within(account).getByRole('button', { name: 'Connect' }));
  expect(await within(account).findByText('Flayr refused this key, so nothing was stored.')).toBeTruthy();
  expect(within(account).getByRole('button', { name: 'Connect' })).toBeTruthy();
  expect(within(account).getByRole('button', { name: 'Link Flayr' })).toBeTruthy();
});
