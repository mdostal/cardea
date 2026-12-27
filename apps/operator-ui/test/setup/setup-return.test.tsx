// Setup knows what is done and every page it opens leads back (PANT-3617): the phone, calendar and knowledge pages
// opened from setup carry `from=setup` in their address and lead back to the offers; an offer is ticked only when the
// service says it is there, so "Not now" ticks nothing and another browser ticks the same ones; the owner's own words
// in the setup chat are drawn as their own text, not boxed as outside text. Invented names only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Route, Switch } from 'wouter';
import type { PhoneLine as Line } from '../../src/api/person';
import { ConnectCalendar } from '../../src/screens/ConnectCalendar';
import { Knowledge } from '../../src/screens/Knowledge';
import { PhoneLine } from '../../src/screens/PhoneLine';
import { OwnWords } from '../../src/setup/SetupChat';
import { BACK_TO_SETUP, FROM_SETUP, fromSetup, openedFromSetup, SETUP_RETURN_PATH } from '../../src/setup/paths';
import { FirstFive } from '../../src/setup/first/FirstFive';
import { CONNECT_PATH, EMPTY, FIRST_KEY } from '../../src/setup/first/state';
import { fakePhoneLine, fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok } from '../support/wizard';

const NUMBER = '+14155550100';

const row = (capability: string, adapter: string | null) => ({
  capability,
  adapter,
  adapter_label: adapter === null ? null : 'Cal.com',
  settings: 'wizard',
  label: capability,
  about: `About ${capability}`,
  main: true,
});

/** settings.show as the service answers it: whether a calendar is chosen, and how many knowledge entries it has. */
function settingsOf(options: { booking?: boolean; facts?: number } = {}) {
  return ok({
    receptionist: SLUG,
    revision: 1,
    knowledge_entries: Array.from({ length: options.facts ?? 0 }, (_, i) => ({ id: `f${i}`, level: 'public' })),
    settings: [{ setting: 'response_rules.may_respond', value: true }],
    adapters: [row('channel', null), row('booking', options.booking ? 'booking.calcom' : null)],
  });
}

function open(path: string, line: Partial<Line>, settings = settingsOf()) {
  const { client } = clientOver({ 'settings.show': () => settings });
  const services = fakeServices({ client, person: { phoneLine: async () => fakePhoneLine(line) } });
  return renderScreen(
    <Switch>
      <Route path="/settings/phone">
        <PhoneLine slug={SLUG} />
      </Route>
      <Route path="/start/:page?">
        <FirstFive />
      </Route>
    </Switch>,
    { services, path },
  );
}

/** The offer in the list by its title: its button says whether it is done. */
const offer = (title: string) =>
  within(screen.getByRole('list', { name: 'What you can connect' })).getByRole('button', {
    name: new RegExp(`^${title}`),
  });

beforeEach(() => localStorage.clear());

describe('the address of a page opened from setup', () => {
  it('carries from=setup, also after a search part, and is read back', () => {
    expect(fromSetup('/settings/phone')).toBe(`/settings/phone?${FROM_SETUP}`);
    expect(fromSetup('/knowledge?tab=facts')).toBe('/knowledge?tab=facts&from=setup');
    expect(openedFromSetup('?from=setup')).toBe(true);
    expect(openedFromSetup('tab=facts&from=setup')).toBe(true);
    expect(openedFromSetup('')).toBe(false);
    expect(openedFromSetup('from=settings')).toBe(false);
    expect(SETUP_RETURN_PATH).toBe(CONNECT_PATH);
  });

  it('the Connect place opens the phone, calendar and knowledge pages with the way back in their address', async () => {
    const user = userEvent.setup();
    localStorage.setItem(FIRST_KEY, JSON.stringify({ ...EMPTY, slug: SLUG, talked: true }));
    open('/start/connect', {});
    expect((await screen.findByRole('link', { name: 'Get a phone number' })).getAttribute('href')).toBe(
      '/settings/phone?from=setup',
    );
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.getByRole('link', { name: 'Connect a calendar' }).getAttribute('href')).toBe(
      '/settings/reconfigure/booking?from=setup',
    );
    await user.click(offer('More knowledge'));
    expect(screen.getByRole('link', { name: 'Add knowledge' }).getAttribute('href')).toBe('/knowledge?from=setup');
  });
});

describe('back to setup', () => {
  it('given the phone page opened from setup, when a number is connected, "Back to setup" leads to the offers and the phone offer is ticked', async () => {
    const user = userEvent.setup();
    localStorage.setItem(FIRST_KEY, JSON.stringify({ ...EMPTY, slug: SLUG, talked: true }));
    const { location } = open('/settings/phone?from=setup', {
      company: 'Example Phone',
      connected: true,
      number: NUMBER,
    });
    await screen.findByText(/is connected\./);
    expect(screen.queryByRole('link', { name: 'Back to Settings' })).toBeNull();
    const back = screen.getAllByRole('link', { name: BACK_TO_SETUP });
    expect(back.length).toBeGreaterThan(0);
    for (const link of back) expect(link.getAttribute('href')).toBe(SETUP_RETURN_PATH);
    await user.click(back[0] as HTMLElement);
    await screen.findByRole('heading', { name: 'Connect' });
    expect(location.history?.at(-1)).toBe(SETUP_RETURN_PATH);
    await waitFor(() => expect(offer('A phone number').textContent).toContain('done'));
    expect(offer('A phone number').textContent).not.toContain('not done');
    expect(screen.getByText('+1 415 555 0100 is connected.')).toBeTruthy();
    // The card moves past the offer that is there.
    expect(screen.getByRole('heading', { name: 'A calendar' })).toBeTruthy();
  });

  it('the phone page opened from elsewhere keeps its own way back', async () => {
    open('/settings/phone', { company: 'Example Phone', connected: true, number: NUMBER });
    await screen.findByText(/is connected\./);
    expect(screen.getByRole('link', { name: 'Back to Settings' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: BACK_TO_SETUP })).toBeNull();
  });

  it('the calendar and knowledge pages lead back to setup when opened from it, and only then', async () => {
    const { client } = clientOver({});
    const services = fakeServices({ client });
    const calendar = renderScreen(<ConnectCalendar slug={SLUG} />, {
      services,
      path: fromSetup('/settings/reconfigure/booking'),
    });
    expect((await screen.findByRole('link', { name: BACK_TO_SETUP })).getAttribute('href')).toBe(SETUP_RETURN_PATH);
    calendar.unmount();
    const knowledge = renderScreen(<Knowledge />, { services, path: fromSetup('/knowledge') });
    expect((await screen.findByRole('link', { name: BACK_TO_SETUP })).getAttribute('href')).toBe(SETUP_RETURN_PATH);
    knowledge.unmount();
    renderScreen(<Knowledge />, { services, path: '/knowledge' });
    await screen.findByRole('heading', { name: 'Knowledge' });
    expect(screen.queryByRole('link', { name: BACK_TO_SETUP })).toBeNull();
  });
});

describe('done is read from the service', () => {
  it('given "Not now", when setup is opened again, that offer is not ticked and can be chosen', async () => {
    const user = userEvent.setup();
    localStorage.setItem(FIRST_KEY, JSON.stringify({ ...EMPTY, slug: SLUG, talked: true }));
    const first = open('/start/connect', {});
    expect(await screen.findByRole('heading', { name: 'A phone number' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.getByRole('heading', { name: 'A calendar' })).toBeTruthy();
    expect(offer('A phone number').textContent).toContain('not done yet');
    first.unmount();

    // Setup opened again: the browser remembers how far it got, and still ticks nothing that is not there.
    open('/start/connect', {});
    expect(await screen.findByRole('heading', { name: 'A calendar' })).toBeTruthy();
    expect(offer('A phone number').textContent).toContain('not done yet');
    await user.click(offer('A phone number'));
    expect(screen.getByRole('heading', { name: 'A phone number' })).toBeTruthy();
    expect(offer('A phone number').getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('link', { name: 'Get a phone number' })).toBeTruthy();
  });

  it('given a second browser, when setup is opened there, the same offers are ticked', async () => {
    const service = settingsOf({ booking: true, facts: 3 });
    const line = { company: 'Example Phone', connected: true, number: NUMBER };
    const ticks = () =>
      ['A phone number', 'A calendar', 'Another role', 'More knowledge'].map(
        (title) => !offer(title).textContent?.includes('not done'),
      );

    // The first browser made the receptionist here.
    localStorage.setItem(FIRST_KEY, JSON.stringify({ ...EMPTY, slug: SLUG, talked: true }));
    const here = open('/start/connect', line, service);
    await waitFor(() => expect(ticks()).toEqual([true, true, false, true]));
    expect(screen.getByText('Cal.com is connected.')).toBeTruthy();
    expect(screen.getByText('It knows 3 things.')).toBeTruthy();
    here.unmount();

    // A second browser has nothing stored; it reads the receptionist chosen at the top from the service.
    localStorage.clear();
    open('/start/connect', line, service);
    await waitFor(() => expect(ticks()).toEqual([true, true, false, true]));
  });

  it('a stored step counter alone ticks nothing', async () => {
    localStorage.setItem(FIRST_KEY, JSON.stringify({ ...EMPTY, slug: SLUG, talked: true, next: 2 }));
    open('/start/connect', {});
    expect(await screen.findByRole('heading', { name: 'Another role' })).toBeTruthy();
    for (const title of ['A phone number', 'A calendar', 'Another role', 'More knowledge'])
      expect(offer(title).textContent).toContain('not done yet');
  });
});

describe('the owner in the setup chat', () => {
  it("draws the owner's own words as plain text, not as marked outside text", () => {
    renderScreen(<OwnWords text={'<b>We fix bikes</b>'} />);
    const own = screen.getByText('<b>We fix bikes</b>');
    expect(own.closest('.untrusted')).toBeNull();
    expect(own.closest('.setup-own')).toBeTruthy();
    expect(own.querySelector('b')).toBeNull();
    expect(screen.queryByText('Operator line')).toBeNull();
  });
});
