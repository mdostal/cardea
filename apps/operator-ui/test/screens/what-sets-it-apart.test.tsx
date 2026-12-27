// PANT-3534: what sets Cardea apart is said up front. The first screen after setup lists the six; Home shows each with
// how it stands and one next step; "Works with your AI" is one page in the main menu, with the lines to copy, what an
// assistant may ask for, that a person approves changes, and when one last used it.
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ANSWERING } from '../../src/app/connections';
import { sections } from '../../src/app/routes';
import { reconfigurePath, SETTINGS_PATH } from '../../src/screens/Settings';
import { APART, ApartList, WhatItDoes } from '../../src/screens/WhatItDoes';
import { AI_PATH, CLAUDE_CODE_LINE, DESKTOP_CONFIG, WithYourAi } from '../../src/screens/WithYourAi';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

const SIX = [
  'Remembers callers',
  'Answers from what you checked',
  'Sits in your meetings',
  'Follows your rules',
  'Run by you',
  'Works with your AI',
];

const adapter = (capability: string, chosen: string | null, label: string | null = null) => ({
  capability,
  adapter: chosen,
  adapter_label: label,
  settings: 'wizard',
  label: capability,
  about: '',
  main: true,
});

function client(options: { calendar: boolean; facts: number; people: number; ai?: { at: string; scope: 'read' } }) {
  return createFakeClient({
    'settings.show': () => ({
      receptionist: SLUG,
      revision: 1,
      knowledge_entries: Array.from({ length: options.facts }, (_, i) => ({ id: `k${i}`, level: 'public' })),
      settings: [
        { setting: ANSWERING, value: false },
        { setting: 'booking.mode', value: 'hold' },
        { setting: 'sellers.standing_offer', value: 'none' },
      ],
      adapters: [
        adapter('calendar', options.calendar ? 'calendar.google' : null),
        adapter('host', 'host.local', 'This computer'),
      ],
    }),
    'contacts.list': () => ({ contacts: [], total: options.people }),
    'status.get': () =>
      options.ai
        ? { receptionists: [], ai: { last_used_at: options.ai.at, scope: options.ai.scope } }
        : { receptionists: [] },
  } as never);
}

describe('what sets it apart', () => {
  it('lists the six in plain words after setup, in the same order as everywhere', () => {
    render(<ApartList />);
    const list = screen.getByRole('region', { name: 'What it does for you' });
    expect(APART.map((one) => one.title)).toEqual(SIX);
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.querySelector('strong')?.textContent),
    ).toEqual(SIX);
  });

  it('Home shows each with how it stands and one next step', async () => {
    const { client: fake } = client({ calendar: false, facts: 0, people: 3 });
    renderScreen(<WhatItDoes slug={SLUG} />, { services: fakeServices({ client: fake }) });
    const card = await screen.findByRole('region', { name: 'What it does for you' });
    expect(await within(card).findByText('Remembers 3 people')).toBeTruthy();
    expect(within(card).getByText('Knows nothing you taught it yet')).toBeTruthy();
    expect(
      within(card)
        .getByRole('link', { name: /Teach it/ })
        .getAttribute('href'),
    ).toBe('/knowledge');
    expect(within(card).getByText('Your rules: asks you before it books')).toBeTruthy();
    expect(within(card).getByText(/Runs on This computer; important changes wait for your yes/)).toBeTruthy();
    expect(await within(card).findByText('No assistant has used it yet')).toBeTruthy();
    const href = (name: RegExp) => within(card).getByRole('link', { name }).getAttribute('href');
    expect(href(/See them/)).toBe('/contacts');
    expect(href(/Connect invitations/)).toBe(reconfigurePath('calendar'));
    expect(href(/Change.*Follows your rules/)).toBe(SETTINGS_PATH);
    expect(href(/Approvals/)).toBe('/approvals');
    expect(href(/Connect your AI/)).toBe(AI_PATH);
  });

  it('with a calendar and facts, the card leads to meetings and counts what it was taught', async () => {
    const { client: fake } = client({ calendar: true, facts: 1, people: 1 });
    renderScreen(<WhatItDoes slug={SLUG} />, { services: fakeServices({ client: fake }) });
    const card = await screen.findByRole('region', { name: 'What it does for you' });
    expect(within(card).getByText('Knows 1 fact you gave it')).toBeTruthy();
    expect(await within(card).findByText('Remembers 1 person')).toBeTruthy();
    expect(
      within(card)
        .getByRole('link', { name: /Meetings/ })
        .getAttribute('href'),
    ).toBe('/meetings');
  });
});

describe('Works with your AI', () => {
  it('is one page in the main menu, beside Settings', () => {
    const settings = sections.find((section) => section.label === 'Settings');
    expect(settings?.screens.map((one) => [one.path, one.label])).toContainEqual([AI_PATH, 'Works with your AI']);
  });

  it('gives the read-only lines to copy, says what it may ask for, that a person approves, and when it last connected', async () => {
    const { client: fake } = client({
      calendar: false,
      facts: 0,
      people: 0,
      ai: { at: '2026-01-02T10:00:00.000Z', scope: 'read' },
    });
    renderScreen(<WithYourAi />, { services: fakeServices({ client: fake }), path: AI_PATH });
    expect(screen.getByRole('heading', { level: 1, name: 'Works with your AI' })).toBeTruthy();
    expect(await screen.findByText(/^Last used .*, read only$/)).toBeTruthy();
    const connect = screen.getByRole('region', { name: 'Connect it, read-only first' });
    expect(CLAUDE_CODE_LINE).toBe('claude mcp add cardea -- cardea mcp');
    expect(within(connect).getByText(CLAUDE_CODE_LINE)).toBeTruthy();
    expect(JSON.parse(DESKTOP_CONFIG)).toEqual({ mcpServers: { cardea: { command: 'cardea', args: ['mcp'] } } });
    expect(within(connect).getAllByRole('button', { name: /^Copy:/ })).toHaveLength(2);
    const may = screen.getByRole('region', { name: 'What it may ask for' });
    expect(within(may).getByText('cardea mcp --scope write')).toBeTruthy();
    expect(may.textContent).toMatch(/waits under Approvals until a person says yes/);
    expect(within(may).getByRole('link', { name: 'Approvals' }).getAttribute('href')).toBe('/approvals');
  });

  it('says so when no assistant has used it yet', async () => {
    const { client: fake } = client({ calendar: false, facts: 0, people: 0 });
    renderScreen(<WithYourAi />, { services: fakeServices({ client: fake }), path: AI_PATH });
    expect(await screen.findByText('No assistant has used it yet')).toBeTruthy();
  });
});
