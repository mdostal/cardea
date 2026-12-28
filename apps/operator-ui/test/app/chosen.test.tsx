// PANT-3703: until receptionist.list answers, a screen without a chosen receptionist shows a loading line, not "No
// receptionist selected"; when the list could not be read it says so and offers to try again; once it answered with
// none, the empty state is as before. One hook (`useChosen`) and one component (`NoReceptionist`) decide it.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { NoReceptionist, useChosen } from '../../src/app/chosen';
import { ReceptionistsProvider } from '../../src/app/receptionists';
import { SelectionProvider, ServicesProvider } from '../../src/app/services';
import { Calendar } from '../../src/screens/Calendar';
import { ContactCardScreen } from '../../src/screens/ContactCard';
import { HomeScreen } from '../../src/screens/Home';
import { Interviews } from '../../src/screens/Interviews';
import { Knowledge } from '../../src/screens/Knowledge';
import { Levels } from '../../src/screens/Levels';
import { Meetings } from '../../src/screens/Meetings';
import { Roles } from '../../src/screens/Roles';
import { Settings } from '../../src/screens/Settings';
import { YourRules } from '../../src/screens/YourRules';
import { createFakeClient, defaultHandlers, type Handlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

const EMPTY = 'No receptionist selected';
const never = () => new Promise<never>(() => {});

function draw(ui: ReactElement, list: Handlers['receptionist.list'], slug: string | null = null) {
  const { client, calls } = createFakeClient({ ...defaultHandlers(), 'receptionist.list': list } as Handlers);
  const { hook } = memoryLocation({ path: '/somewhere' });
  render(
    <ServicesProvider services={fakeServices({ client })}>
      <SelectionProvider selection={{ slug, select: () => {} }}>
        <Router hook={hook}>
          <ReceptionistsProvider>{ui}</ReceptionistsProvider>
        </Router>
      </SelectionProvider>
    </ServicesProvider>,
  );
  return { calls };
}

function Probe() {
  const chosen = useChosen();
  return (
    <>
      <span data-testid="state">{chosen.state}</span>
      <NoReceptionist chosen={chosen} />
    </>
  );
}

describe('useChosen and NoReceptionist (PANT-3703)', () => {
  it('shows a loading line while receptionist.list has not answered', async () => {
    draw(<Probe />, never);
    expect(screen.getByTestId('state').textContent).toBe('loading');
    expect(screen.getByText("Loading receptionists…")).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('keeps loading while the top bar is about to choose from an answered list', async () => {
    draw(<Probe />, () => ({ receptionists: [{ slug: 'front-desk', level: 'screening' }] }));
    await screen.findByText("Loading receptionists…");
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByTestId('state').textContent).toBe('loading');
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('says the list could not be read and tries again', async () => {
    let fail = true;
    const { calls } = draw(<Probe />, () => {
      if (fail) throw new Error('service is restarting');
      return { receptionists: [] };
    });
    expect(await screen.findByText('Could not read your receptionists.')).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
    fail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(calls.filter((call) => call.name === 'receptionist.list')).toHaveLength(2);
  });

  it('shows the empty state when the list answered and none is chosen', async () => {
    draw(<Probe />, () => ({ receptionists: [] }));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(screen.getByTestId('state').textContent).toBe('none');
  });

  it('is the chosen receptionist once there is one, and draws nothing in its place', () => {
    draw(<Probe />, never, 'studio');
    expect(screen.getByTestId('state').textContent).toBe('chosen');
    expect(screen.queryByText("Loading receptionists…")).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('outside the list provider (a screen drawn on its own) knows only the choice', () => {
    render(
      <SelectionProvider selection={{ slug: null, select: () => {} }}>
        <Probe />
      </SelectionProvider>,
    );
    expect(screen.getByText(EMPTY)).toBeTruthy();
  });
});

const SCREENS: [string, ReactElement][] = [
  ['Home', <HomeScreen key="home" />],
  ['Calendar', <Calendar key="calendar" />],
  ['Meetings', <Meetings key="meetings" />],
  ['Knowledge', <Knowledge key="knowledge" />],
  ['Levels', <Levels key="levels" />],
  ['Roles', <Roles key="roles" />],
  ['Interviews', <Interviews key="interviews" />],
  ['Settings', <Settings key="settings" />],
  ['YourRules', <YourRules key="rules" />],
  ['ContactCard', <ContactCardScreen key="contact" />],
];

describe('every screen that needs a receptionist (PANT-3703)', () => {
  it.each(SCREENS)('%s shows a loading line, not the empty state, while the list is read', (_name, ui) => {
    draw(ui, never);
    expect(screen.getAllByText('Loading receptionists…').length).toBeGreaterThan(0);
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it.each(SCREENS)('%s offers to try again when the list could not be read', async (_name, ui) => {
    draw(ui, () => {
      throw new Error('down');
    });
    expect(await screen.findByText('Could not read your receptionists.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it.each(SCREENS)('%s shows the empty state once the list answered with none', async (_name, ui) => {
    draw(ui, () => ({ receptionists: [] }));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
  });
});
