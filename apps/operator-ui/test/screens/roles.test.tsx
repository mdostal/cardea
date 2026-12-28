import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { RolePairing } from '../../src/api/operations';
import { AssistantsCompare } from '../../src/screens/AssistantsCompare';
import { Roles } from '../../src/screens/Roles';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';

const ROLES: RolePairing[] = [
  {
    role: SLUG,
    audience: 'outside',
    default_assistant: SLUG,
    allowed: [],
    derived: true,
    pick: 'one',
    mix: null,
  },
  {
    role: 'team-desk',
    audience: 'inside',
    default_assistant: 'ops',
    allowed: [],
    derived: false,
    pick: 'one',
    mix: null,
  },
];

const PENDING = {
  kind: 'pending_approval' as const,
  approval: { id: 'ap_roles', summary: 'Pair role front-desk', expires_at: '2026-12-24T00:00:00Z' },
  untrusted: {},
};

function roleHandlers(extra: Handlers = {}): Handlers {
  return {
    'roles.show': () => ({ roles: ROLES }),
    'assistants.list': () => ({
      kind: 'done',
      data: {
        assistants: [
          { slug: 'ada', derived: false, character: null, voice: null, roles: [] },
          {
            slug: SLUG,
            derived: true,
            character: SLUG,
            voice: null,
            roles: [{ role: SLUG, audience: 'outside', default: true }],
          },
          {
            slug: 'ops',
            derived: false,
            character: null,
            voice: null,
            roles: [{ role: 'team-desk', audience: 'inside', default: true }],
          },
        ],
      },
      untrusted: {
        'assistants[0].name': { text: 'Ada', source: 'operator', truncated: false },
        'assistants[1].name': { text: '<b>Front</b>', source: 'operator', truncated: false },
      },
    }),
    'roles.assign': () => PENDING,
    ...extra,
  };
}

function renderRoles(handlers = roleHandlers()) {
  const fake = createFakeClient(handlers);
  renderScreen(<Roles />, { services: fakeServices({ client: fake.client }) });
  return fake;
}

describe('Roles screen (PANT-3388)', () => {
  it('sends a weighted mix as a pending approval and changes nothing yet', async () => {
    const user = userEvent.setup();
    const { calls } = renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });

    // Assistant names are operator text, shown as text and never as HTML.
    expect(within(form).getByText('<b>Front</b>')).toBeTruthy();
    expect(form.querySelector('b')).toBeNull();

    await user.click(within(form).getByRole('checkbox', { name: 'Ada' }));
    await user.click(within(form).getByRole('radio', { name: /^Several/ }));
    const adaWeight = within(form).getByRole('spinbutton', { name: 'Share for Ada (1 to 100)' });
    await user.clear(adaWeight);
    await user.type(adaWeight, '30');
    const ownWeight = within(form).getByRole('spinbutton', { name: 'Share for <b>Front</b> (1 to 100)' });
    await user.clear(ownWeight);
    await user.type(ownWeight, '70');
    await user.click(within(form).getByRole('checkbox', { name: 'Same assistant for a returning caller' }));
    await user.click(within(form).getByRole('button', { name: 'Send for approval' }));

    await screen.findByText(/Nothing has changed yet/);
    // It is decided on this page, not at a terminal (D110).
    expect(await screen.findByRole('button', { name: /Approve/ })).toBeTruthy();
    expect(calls.filter((c) => c.name === 'roles.assign').map((c) => c.input)).toEqual([
      {
        role: SLUG,
        audience: 'outside',
        default_assistant: SLUG,
        allowed: ['ada'],
        pick: 'mix',
        keep_per_contact: false,
        weights: { [SLUG]: 70, ada: 30 },
      },
    ]);
  });

  it('sends one assistant without weights, with the default the operator chose', async () => {
    const user = userEvent.setup();
    const { calls } = renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    await user.click(within(form).getByRole('checkbox', { name: 'Ada' }));
    const defaults = within(form).getAllByRole('radio', { name: 'The usual one' });
    await user.click(defaults[0] as HTMLElement);
    await user.click(within(form).getByRole('button', { name: 'Send for approval' }));
    await screen.findByText(/Nothing has changed yet/);
    expect(calls.find((c) => c.name === 'roles.assign')?.input).toEqual({
      role: SLUG,
      audience: 'outside',
      default_assistant: 'ada',
      allowed: [SLUG],
      pick: 'one',
      keep_per_contact: true,
    });
  });

  it('shows the wall warning before a change that puts an assistant on both sides', async () => {
    const user = userEvent.setup();
    renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    expect(within(form).queryByText(/would answer both/)).toBeNull();

    await user.click(within(form).getByRole('checkbox', { name: 'ops' }));
    expect(
      within(form).getByText(
        `Warning: With this change to ${SLUG}, assistant ops would answer both for people outside and for the team. It reads nothing internal on an outside call and never says it holds other roles, but callers on both sides hear the same name and manner.`,
      ),
    ).toBeTruthy();

    await user.click(within(form).getByRole('checkbox', { name: 'ops' }));
    expect(within(form).queryByText(/would answer both/)).toBeNull();
  });

  it('refuses a weight outside 1 to 100 before sending', async () => {
    const user = userEvent.setup();
    const { calls } = renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    await user.click(within(form).getByRole('checkbox', { name: 'Ada' }));
    await user.click(within(form).getByRole('radio', { name: /^Several/ }));
    const adaWeight = within(form).getByRole('spinbutton', { name: 'Share for Ada (1 to 100)' });
    await user.clear(adaWeight);
    await user.type(adaWeight, '101');
    expect(within(form).getByText('The share for ada must be a whole number from 1 to 100.')).toBeTruthy();
    expect((within(form).getByRole('button', { name: 'Send for approval' }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((c) => c.name === 'roles.assign')).toBe(false);
  });

  // PANT-3614: the weekly turns live on this page, not on Customize.
  it('starts weekly turns here: equal turns, picked anew, a week each', async () => {
    const user = userEvent.setup();
    const { calls } = renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    await user.click(within(form).getByRole('checkbox', { name: 'Ada' }));
    await user.click(within(form).getByRole('radio', { name: /^Take turns/ }));
    // Turns are equal: no share to type.
    expect(within(form).queryByRole('spinbutton')).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Send for approval' }));
    await screen.findByText(/Nothing has changed yet/);
    expect(calls.find((c) => c.name === 'roles.assign')?.input).toEqual({
      role: SLUG,
      audience: 'outside',
      default_assistant: SLUG,
      allowed: ['ada'],
      pick: 'mix',
      weights: { [SLUG]: 1, ada: 1 },
      keep_per_contact: false,
      turn: 'week',
    });
  });

  it('asks for two assistants before turns can start', async () => {
    const user = userEvent.setup();
    renderRoles();
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    await user.click(within(form).getByRole('radio', { name: /^Take turns/ }));
    expect(within(form).getByText('Taking turns needs at least two ticked assistants.')).toBeTruthy();
    expect((within(form).getByRole('button', { name: 'Send for approval' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the turns in use, and changes them back to one assistant here', async () => {
    const user = userEvent.setup();
    const weekly: RolePairing = {
      ...(ROLES[0] as RolePairing),
      allowed: ['ada'],
      pick: 'mix',
      mix: { weights: { [SLUG]: 1, ada: 1 }, keep_per_contact: false, turn: 'week' },
    };
    const { calls } = renderRoles(roleHandlers({ 'roles.show': () => ({ roles: [weekly, ROLES[1] as RolePairing] }) }));
    const form = await screen.findByRole('form', { name: `Assistants for ${SLUG}` });
    // Operator text stays text.
    expect(form.querySelector('[data-turns]')?.textContent).toBe(
      'Taking turns, a week each: <b>Front</b>, Ada. The turn changes every Monday.',
    );
    expect((within(form).getByRole('radio', { name: /^Take turns/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(form).getByRole('radio', { name: /^One/ }));
    await user.click(within(form).getByRole('button', { name: 'Send for approval' }));
    await screen.findByText(/Nothing has changed yet/);
    expect(calls.find((c) => c.name === 'roles.assign')?.input).toMatchObject({ pick: 'one', allowed: ['ada'] });
  });

  it('opens the role the address names, so other pages can lead here', async () => {
    const fake = createFakeClient(roleHandlers());
    renderScreen(<Roles />, { services: fakeServices({ client: fake.client }), path: '/roles?role=team-desk' });
    const form = await screen.findByRole('form', { name: 'Assistants for team-desk' });
    expect(within(form).getByText('Answers for the team only.')).toBeTruthy();
  });

  it('says so when the selected receptionist has no role this session may change', async () => {
    renderRoles({ ...roleHandlers(), 'roles.show': () => ({ roles: [] }) });
    expect(await screen.findByText('No role to show')).toBeTruthy();
  });
});

describe('Compare assistants screen (PANT-3388)', () => {
  const answer = {
    min_calls: 20,
    roles: [
      {
        role: SLUG,
        verdict: 'Too few calls to tell: each assistant needs at least 20.',
        assistants: [
          {
            assistant: 'ada',
            calls: 12,
            from_mix: 9,
            score: 81,
            scored_calls: 7,
            outcomes: { forwarded: 3, message_taken: 5, ended: 4 },
            average_seconds: 95,
            hang_ups: 1,
            enough_calls: false,
          },
          {
            assistant: SLUG,
            calls: 3,
            from_mix: 3,
            score: null,
            scored_calls: 0,
            outcomes: { forwarded: 0, message_taken: 1, ended: 2 },
            average_seconds: null,
            hang_ups: 2,
            enough_calls: false,
          },
        ],
      },
    ],
  };

  it('shows calls, mix, score, outcomes, length, hang-ups and the verdict, and filters to the mix', async () => {
    const user = userEvent.setup();
    const fake = createFakeClient({ 'assistants.compare': () => answer });
    renderScreen(<AssistantsCompare />, { services: fakeServices({ client: fake.client }) });

    const table = await screen.findByRole('region', { name: `Assistants of ${SLUG}` });
    expect(within(table).getByText('Too few calls to tell: each assistant needs at least 20.')).toBeTruthy();
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['ada', '12', '9', '81 (7 scored)', '3', '5', '4', '1 min 35 s', '1', 'too few'],
      [SLUG, '3', '3', 'not scored', '0', '1', '2', 'none', '2', 'too few'],
    ]);

    await user.click(screen.getByRole('checkbox', { name: 'Only calls from the mix' }));
    await waitFor(() =>
      expect(fake.calls.filter((c) => c.name === 'assistants.compare').map((c) => c.input)).toEqual([
        { from_mix_only: false },
        { from_mix_only: true },
      ]),
    );
  });
});
