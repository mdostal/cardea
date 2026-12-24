// PANT-3425: Contacts opens on the people, so a person is found by name instead of by an id.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ContactCardScreen } from '../../src/screens/ContactCard';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { done } from '../support/records';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const given = (text: string) => ({ text, source: 'party' as const, truncated: false });
const person = (id: string, names: number, conversations: number) => ({
  contact_id: id,
  names: Array.from({ length: names }, () => ({})),
  last_at: '2026-12-12T12:00:00.000Z',
  conversations,
  level: id === 'contact-1' ? 'client' : null,
});

function people(extra: Partial<Handlers> = {}) {
  return createFakeClient({
    ...defaultHandlers(),
    'contacts.list': ({ search }) =>
      search
        ? done(
            { people: search === 'nobody' ? [] : [person('contact-1', 1, 1)], total: search === 'nobody' ? 0 : 1 },
            { 'people[0].names[0].name': given('Dana Example') },
          )
        : done(
            { people: [person('contact-1', 2, 1), person('contact-2', 0, 3)], total: 60 },
            {
              'people[0].names[0].name': given('<b>Dana</b> Example'),
              'people[0].names[1].name': given('Lee Example'),
              'people[0].email': given('dana@example.com'),
            },
          ),
    ...extra,
  } as Handlers);
}

const rows = () => within(screen.getByRole('list', { name: 'People' })).getAllByRole('listitem');

describe('PANT-3425 Contacts', () => {
  it('lists the people with what they gave as text, and opens a card by its row', async () => {
    const { client } = people();
    const { container, location } = renderScreen(<ContactCardScreen />, {
      services: fakeServices({ client }),
      path: '/contacts',
    });
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]?.textContent).toContain('<b>Dana</b> Example');
    expect(rows()[0]?.textContent).toContain('Lee Example');
    expect(rows()[0]?.textContent).toContain('dana@example.com');
    expect(rows()[0]?.textContent).toContain('1 conversation');
    expect(rows()[0]?.textContent).toContain('client');
    expect(rows()[1]?.textContent).toContain('No name given');
    expect(rows()[1]?.textContent).toContain('3 conversations');
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelectorAll('.untrusted-mark')).toHaveLength(1);
    expect(screen.getByText(/Showing 2 of 60/)).toBeTruthy();
    // The look-up by id stays, one step further.
    expect(screen.getByText('Look up by id, number or email').closest('details')?.open).toBe(false);
    await userEvent.setup().click(within(rows()[0] as HTMLElement).getByRole('link'));
    expect(location.history.at(-1)).toBe('/contacts/contact-1');
  });

  it('searches on the server, once typing rests, and says when nobody matches', async () => {
    const { client, calls } = people();
    renderScreen(<ContactCardScreen />, { services: fakeServices({ client }), path: '/contacts' });
    await waitFor(() => expect(rows()).toHaveLength(2));
    const user = userEvent.setup();
    const box = screen.getByRole('searchbox', { name: 'Find a person' });
    await user.type(box, 'dana');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.clear(box);
    await user.type(box, 'nobody');
    await screen.findByText('Nobody matches');
    const asked = calls.filter((call) => call.name === 'contacts.list').map((call) => call.input);
    expect(asked).toContainEqual({ slug: 'front-desk', limit: 50, search: 'dana' });
    expect(asked.length).toBeLessThan(8);
  });

  it('explains an empty list, and offers another try when it could not be read', async () => {
    const empty = people({ 'contacts.list': () => done({ people: [], total: 0 }, {}) } as Partial<Handlers>);
    const first = renderScreen(<ContactCardScreen />, {
      services: fakeServices({ client: empty.client }),
      path: '/contacts',
    });
    await screen.findByText('Nobody yet');
    first.unmount();
    const down = people({
      'contacts.list': () => {
        throw new Error('down');
      },
    } as Partial<Handlers>);
    renderScreen(<ContactCardScreen />, { services: fakeServices({ client: down.client }), path: '/contacts' });
    await screen.findByText('The people could not be read.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
