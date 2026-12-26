// s20-flayr-pick-import: "Add from Flayr" lists the linked account's characters with the stills the receptionist
// checked, imports the picked one after the confirmation, and says plainly when Flayr will not export (S20.93).
// "Refresh from Flayr" shows what would change, then asks; the operator sees who wears it beside Approve.
// The real operations client runs against a fake operator listener, so confirmations and errors go its way.
import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createOperationsClient } from '../../src/api/client';
import { createMemorySession } from '../../src/api/session';
import { AddFromFlayr, RefreshFromFlayr } from '../../src/screens/FlayrCharacters';
import { fakeServices, renderWithServices } from '../support/render';

const CANNOT_EXPORT = 'Flayr says this account cannot export characters yet';
const CONFIRM = 'Import the Flayr character two into the character library.';
const STILL = `data:image/png;base64,${btoa('still')}`;
const outside = (text: string) => ({ text, source: 'flayr', truncated: false });

type Answer = { status: number; body: unknown };
type Route = (input: Record<string, unknown>) => Answer;

/** A fake operator listener: answers each operation from `routes` and records every request. */
function listener(routes: Record<string, Route>, confirm = vi.fn(async () => true)) {
  const requests: { name: string; input: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const name = String(url).split('/').pop() ?? '';
    const input = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    requests.push({ name, input });
    const route = routes[name];
    const { status, body } = route
      ? route(input)
      : { status: 400, body: { error: { code: 'invalid_input', message: `no route for ${name}` } } };
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const client = createOperationsClient({ session: createMemorySession('tok-test'), fetch: fetchImpl, confirm });
  return { client, requests, confirm };
}

const done = (data: unknown, untrusted: unknown = {}): Answer => ({ status: 200, body: { data, untrusted } });
const refused = (message: string): Answer => ({ status: 400, body: { error: { code: 'invalid_input', message } } });
const pending = (id: string): Answer => ({
  status: 202,
  body: { data: { pending_approval: { id, summary: 'Refresh a character', expires_at: '' } }, untrusted: {} },
});

const listed = () =>
  done(
    {
      characters: [
        { id: 'one', name: '' },
        { id: 'two', name: '' },
      ],
      next: '',
    },
    {
      'characters[0].name': outside('First <b>Desk</b>'),
      'characters[1].name': outside('Second Desk'),
    },
  );

function flayrRoutes(importRoute: Route): Record<string, Route> {
  return {
    'character.flayr.list': listed,
    'character.flayr.still': ({ id }) => done({ preview: id === 'one' ? STILL : 'data:text/html;base64,PGh0bWw+' }),
    'character.import': importRoute,
  };
}

async function openPicker(routes: Record<string, Route>) {
  const server = listener(routes);
  renderWithServices(<AddFromFlayr />, fakeServices({ client: server.client }));
  fireEvent.click(screen.getByRole('button', { name: 'Add from Flayr' }));
  const picker = await screen.findByRole('region', { name: 'Add from Flayr' });
  await within(picker).findByText('Second Desk');
  return { ...server, picker };
}

it('lists the Flayr characters as text with the checked stills, and imports the picked one after confirming', async () => {
  const { picker, requests } = await openPicker(
    flayrRoutes(({ confirm: text }) =>
      text === CONFIRM
        ? done(
            { receptionist: null, id: 'lib-two', name: '', adapter: 'character.flayr', source: 'two', fallbacks: [] },
            { name: outside('Second Desk') },
          )
        : { status: 409, body: { error: { code: 'confirm_required', message: CONFIRM, confirm: CONFIRM } } },
    ),
  );
  // Flayr's names are text: the markup is shown, never made.
  expect(within(picker).getByText('First <b>Desk</b>')).toBeTruthy();
  expect(picker.querySelector('b')).toBeNull();
  // Only a PNG, JPEG or WebP still is shown.
  const still = await within(picker).findByRole('img', { name: 'Still of First <b>Desk</b>' });
  expect(still.getAttribute('src')).toBe(STILL);
  expect(within(picker).queryByRole('img', { name: 'Still of Second Desk' })).toBeNull();

  const cards = within(picker).getAllByRole('listitem');
  fireEvent.click(within(cards[1] as HTMLElement).getByRole('button', { name: 'Import' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Import it' }));
  expect(await within(picker).findByText(/into the library/)).toBeTruthy();
  const imports = requests.filter((one) => one.name === 'character.import').map((one) => one.input);
  expect(imports).toEqual([{ flayr: 'two' }, { flayr: 'two', confirm: CONFIRM }]);
});

it('S20.93: when Flayr will not export, the page shows the plain message and asks only once', async () => {
  const { picker, requests } = await openPicker(flayrRoutes(() => refused(CANNOT_EXPORT)));
  fireEvent.click(
    within(within(picker).getAllByRole('listitem')[1] as HTMLElement).getByRole('button', { name: 'Import' }),
  );
  expect((await within(picker).findByRole('alert')).textContent).toBe(CANNOT_EXPORT);
  expect(requests.filter((one) => one.name === 'character.import')).toHaveLength(1);
});

function refreshRoutes(worn_by: string[]): Record<string, Route> {
  return {
    'character.flayr.changes': ({ id }) =>
      done(
        { receptionist: null, id, changed: ['name'], preview: '', expect: 'fp-1', worn_by },
        { preview: outside('name: Example Desk → Example Desk Renamed') },
      ),
    'character.refresh': ({ expect: fingerprint }) =>
      fingerprint === 'fp-1' ? pending('ap_refresh') : refused('The character changed on Flayr; look again.'),
  };
}

it('a refresh shows what changes, then names affected assistants beside the browser approval', async () => {
  const { client, requests } = listener(refreshRoutes(['studio', 'annex']));
  renderWithServices(<RefreshFromFlayr id="lib-two" name="Example Desk" />, fakeServices({ client }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh from Flayr' }));
  const panel = await screen.findByRole('region', { name: 'Refresh Example Desk' });
  expect(within(panel).getByText('name: Example Desk → Example Desk Renamed')).toBeTruthy();

  fireEvent.click(within(panel).getByRole('button', { name: 'Ask for approval' }));
  const approve = await within(panel).findByRole('button', { name: 'Approve: refresh' });
  expect(within(panel).getByText(/studio, annex/)).toBeTruthy();
  expect(within(panel).queryByText(/cardea approve/)).toBeNull();
  fireEvent.click(approve);
  expect(await screen.findByText('Refreshed.')).toBeTruthy();
  expect(requests.find((one) => one.name === 'character.refresh')?.input).toEqual({ id: 'lib-two', expect: 'fp-1' });
});

it('a refresh of a character nobody wears can be approved here', async () => {
  const { client } = listener(refreshRoutes([]));
  renderWithServices(<RefreshFromFlayr id="lib-two" name="Example Desk" />, fakeServices({ client }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh from Flayr' }));
  const panel = await screen.findByRole('region', { name: 'Refresh Example Desk' });
  fireEvent.click(within(panel).getByRole('button', { name: 'Ask for approval' }));
  expect(await within(panel).findByText('Waiting for approval.')).toBeTruthy();
  expect(within(panel).queryByText(/at the terminal:/)).toBeNull();
});
