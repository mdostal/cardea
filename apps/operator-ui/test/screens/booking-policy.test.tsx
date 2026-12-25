// PANT-3506 (D117, D110): "Who takes a booking" on the Settings screen. A signed-in person reads the value policy,
// changes from which number they take a booking, sees what would change, asks, and approves it in the page; a stale
// revision changes nothing and says so. A low number never declines anybody, and the screen says so. Per request
// kind, raising how far Cardea assigns on its own waits for Approve; lowering it takes effect after its confirmation.
// Invented slugs and roles only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Operations, ValuePolicy } from '../../src/api/operations';
import { NEVER_DECLINES, WhoTakesABooking } from '../../src/value/BookingPolicy';
import { fakeServices, renderWithServices } from '../support/render';
import { clientOver, needsConfirm, ok, pending, type Reply } from '../support/wizard';

const SLUG = 'studio';
const LOWER = 'Set value autonomy of studio for buy to assistant_calls.';

const SHIPPED: ValuePolicy = {
  bands: [
    { from: 70, outcome: 'operator' },
    { from: 0, outcome: 'assistant' },
  ],
  rules: [],
  assign: {},
  limits: { zone: 'UTC', per_day: null, per_week: null, blocks: [] },
  weights: {},
  kind_weights: {},
  confirm: 'operator_calls',
};

function policyView(revision: number, policy: ValuePolicy): Operations['value.policy.get']['output'] {
  return {
    revision,
    policy,
    approved_at: null,
    pending: [],
    points: {
      facts: [
        { fact: 'request_work_domain', note: 'The address is on a company domain.', points: 10, shipped: 10 },
        { fact: 'request_seller', note: 'They are selling to you.', points: -15, shipped: -15 },
      ],
      kinds: [
        { kind: 'buy', points: policy.kind_weights.buy ?? 20, shipped: 20 },
        { kind: 'pitch_to_us', points: -20, shipped: -20 },
      ],
    },
  };
}

function stand(opts: { propose?: (body: Record<string, unknown>) => Reply } = {}) {
  let revision = 3;
  let policy = SHIPPED;
  let asked: ValuePolicy | null = null;
  const levels: Record<string, 'suggest' | 'assistant_calls' | 'assign_and_tell'> = {
    buy: 'assistant_calls',
    hire: 'assistant_calls',
  };
  let raising: { kind: string; level: 'assign_and_tell' } | null = null;
  const autonomy = () =>
    ok({
      base: 'assistant_calls',
      kinds: Object.entries(levels).map(([kind, level]) => ({ kind, level, set_here: false })),
      levels: [
        { level: 'suggest', what: 'Every assignment waits for you.' },
        { level: 'assistant_calls', what: 'An assistant call assigns itself; an operator call waits.' },
        { level: 'assign_and_tell', what: 'An operator call is assigned at once too, with a notice.' },
      ],
      raises:
        levels.hire === 'assistant_calls'
          ? [{ kind: 'hire', from: 'assistant_calls', to: 'assign_and_tell', confirmed: 10, next: '' }]
          : [],
      raise_after: 10,
    });
  const { client, seen } = clientOver({
    'value.policy.get': () => ok(policyView(revision, policy)),
    'roles.show': () =>
      ok({
        roles: [
          {
            role: 'front_desk',
            audience: 'outside',
            default_assistant: 'iris',
            allowed: ['iris', 'juno'],
            derived: false,
            pick: 'one',
            mix: null,
          },
        ],
      }),
    'value.policy.propose': (body) => {
      if (opts.propose) return opts.propose(body);
      asked = body.policy as ValuePolicy;
      return pending('approval-policy-0001');
    },
    'value.autonomy.show': autonomy,
    'value.autonomy.set': (body) => {
      const kind = body.kind as string;
      const level = body.level as 'suggest' | 'assistant_calls' | 'assign_and_tell';
      if (level === 'assign_and_tell') {
        raising = { kind, level };
        return pending('approval-raise-0001');
      }
      if (level !== 'suggest' && body.confirm !== LOWER) return needsConfirm(LOWER);
      const from = levels[kind] ?? 'assistant_calls';
      levels[kind] = level;
      return ok({ kind, from, to: level, changed: true, next: '' });
    },
  });
  const services = fakeServices({
    client,
    person: {
      look: async (id) => ({ summary: `Change ${id}.`, details: [], terminal_only: false }),
      approve: async (id) => {
        if (id === 'approval-policy-0001' && asked !== null) {
          policy = asked;
          revision += 1;
        }
        if (id === 'approval-raise-0001' && raising !== null) levels[raising.kind] = raising.level;
        return { data: {}, untrusted: {} };
      },
    },
  });
  const rendered = renderWithServices(<WhoTakesABooking slug={SLUG} />, services);
  return { seen, ...rendered, now: () => ({ revision, policy, levels }) };
}

describe('PANT-3506 who takes a booking', () => {
  it('changes from which number you take it, shows what changes, and is in force once approved here', async () => {
    const user = userEvent.setup();
    const { seen, container, now } = stand();
    expect(await screen.findByRole('heading', { name: 'Who takes a booking' })).toBeTruthy();
    // A low number never declines anybody, and the screen says so.
    expect(screen.getByText(NEVER_DECLINES, { exact: false })).toBeTruthy();
    const threshold = await screen.findByLabelText('You take it from');
    expect((threshold as HTMLInputElement).value).toBe('70');
    expect(screen.getByRole('button', { name: 'Ask for approval' })).toHaveProperty('disabled', true);

    await user.clear(threshold);
    await user.type(threshold, '60');
    const changes = container.querySelector('.what-changes') as HTMLElement;
    expect(within(changes).getByText('You take it from 60 (now 70).')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ask for approval' }));

    const asked = seen.find((r) => r.name === 'value.policy.propose');
    expect(asked?.body).toMatchObject({ base_revision: 3 });
    expect((asked?.body.policy as ValuePolicy | undefined)?.bands).toEqual([
      { from: 60, outcome: 'operator' },
      { from: 0, outcome: 'assistant' },
    ]);
    // Nothing changed yet: it waits for Approve, here.
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(now().revision).toBe(3);
    await user.click(await screen.findByRole('button', { name: 'Approve: the booking policy' }));
    expect(await screen.findByText('Approved: the new policy is in force.')).toBeTruthy();
    expect(now().revision).toBe(4);
    await waitFor(() => expect(container.querySelector('[data-revision="4"]')).toBeTruthy());
    expect((screen.getByLabelText('You take it from') as HTMLInputElement).value).toBe('60');
  });

  it('offers 45 for the together band, off by default and not built yet; points and pairs go in the policy', async () => {
    const user = userEvent.setup();
    const { seen, container } = stand();
    const together = await screen.findByRole('checkbox', { name: /together with the assistant/ });
    expect((together as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/Sitting in with the assistant is not built yet/)).toBeTruthy();
    await user.click(together);
    expect((screen.getByLabelText('Together from') as HTMLInputElement).value).toBe('45');
    expect(container.querySelector('.what-changes')?.textContent).toContain('Together from 45 (now off).');

    // Points per kind: only what differs from the shipped ones is stored.
    await user.click(screen.getByText('Points per fact and per kind'));
    const buy = screen.getByRole('spinbutton', { name: 'Wants to buy from you' });
    await user.clear(buy);
    await user.type(buy, '30');
    // The assistant's pair, picked from the outside roles.
    await waitFor(() => expect(screen.getAllByRole('option', { name: 'front_desk' }).length).toBeGreaterThan(0));
    await user.selectOptions(screen.getByLabelText('Assistant calls: role'), 'front_desk');
    await user.selectOptions(screen.getByLabelText('Assistant calls: assistant'), 'juno');
    // Together must start below where you take it.
    const from = screen.getByLabelText('Together from');
    await user.clear(from);
    await user.type(from, '80');
    expect(screen.getByText(/below where you take it/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask for approval' })).toHaveProperty('disabled', true);
    await user.clear(from);
    await user.type(from, '50');
    await user.click(screen.getByRole('button', { name: 'Ask for approval' }));

    const policy = seen.find((r) => r.name === 'value.policy.propose')?.body.policy as ValuePolicy;
    expect(policy.bands).toEqual([
      { from: 70, outcome: 'operator' },
      { from: 50, outcome: 'together' },
      { from: 0, outcome: 'assistant' },
    ]);
    expect(policy.kind_weights).toEqual({ buy: 30 });
    expect(policy.weights).toEqual({});
    expect(policy.assign).toEqual({ assistant: { role: 'front_desk', assistant: 'juno' } });
  });

  it('a stale revision changes nothing and says so', async () => {
    const user = userEvent.setup();
    const message = 'Value policy revision 4 is active now; nothing changed. Propose again against it.';
    stand({
      propose: () => ({ status: 400, body: { error: { code: 'invalid_input', message } } }),
    });
    const threshold = await screen.findByLabelText('You take it from');
    await user.clear(threshold);
    await user.type(threshold, '65');
    await user.click(screen.getByRole('button', { name: 'Ask for approval' }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/Nothing changed yet/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Read it again' })).toBeTruthy();
  });

  it('a raise waits for Approve; a lowering takes effect after its confirmation; nothing raises itself', async () => {
    const user = userEvent.setup();
    const { seen, container, now } = stand();
    const buy = await screen.findByRole('combobox', { name: 'Wants to buy from you' });
    expect(screen.getByText(/Cardea never raises a level itself/)).toBeTruthy();
    // The record supports a raise for hire: offered, never done by Cardea.
    expect(container.querySelector('[data-raise="hire"]')?.textContent).toContain('Assign it and tell me');
    expect(now().levels.hire).toBe('assistant_calls');

    await user.selectOptions(buy, 'assign_and_tell');
    await user.click(screen.getByRole('button', { name: 'Set wants to buy from you' }));
    expect(await screen.findByText(/Nothing changed yet/)).toBeTruthy();
    expect(now().levels.buy).toBe('assistant_calls');
    await user.click(await screen.findByRole('button', { name: 'Approve: the level for wants to buy from you' }));
    expect(await screen.findByText('Approved: the new level is in force.')).toBeTruthy();
    expect(now().levels.buy).toBe('assign_and_tell');
    await waitFor(() =>
      expect(container.querySelector('[data-kind="buy"]')?.getAttribute('data-level')).toBe('assign_and_tell'),
    );

    // Lowering asks for its confirmation, then takes effect with no approval.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Wants to buy from you' }), 'assistant_calls');
    await user.click(screen.getByRole('button', { name: 'Set wants to buy from you' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(LOWER)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(now().levels.buy).toBe('assistant_calls'));
    expect(seen.filter((r) => r.name === 'value.autonomy.set').at(-1)?.body.confirm).toBe(LOWER);
  });

  it('works by keyboard: every control has a name and is reached with Tab', async () => {
    const user = userEvent.setup();
    const { container } = stand();
    await screen.findByLabelText('You take it from');
    await screen.findByRole('combobox', { name: 'Wants to buy from you' });
    for (const element of container.querySelectorAll('button, input, select, summary')) {
      const named =
        element.getAttribute('aria-label') ||
        (element instanceof HTMLInputElement || element instanceof HTMLSelectElement
          ? [...(element.labels ?? [])].map((l) => l.textContent).join('')
          : element.textContent);
      expect(named?.trim(), element.outerHTML.slice(0, 120)).toBeTruthy();
    }
    for (const element of container.querySelectorAll('[aria-describedby]')) {
      expect(document.getElementById(element.getAttribute('aria-describedby') ?? '')).toBeTruthy();
    }
    const threshold = screen.getByLabelText('You take it from');
    for (let i = 0; i < 10 && document.activeElement !== threshold; i++) await user.tab();
    expect(document.activeElement).toBe(threshold);
    await user.keyboard('{Control>}a{/Control}55');
    expect(container.querySelector('.what-changes')?.textContent).toContain('You take it from 55 (now 70).');
  });
});
