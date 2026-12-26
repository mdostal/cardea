// PANT-3521: every phone number on one screen, who answers each, and getting another with the phone company that is
// connected already. Moving and letting go say what happens; a receptionist for the team only is never offered.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { PhoneEntry, RolePairing } from '../../src/api/operations';
import type { PersonClient, PhoneAnswer } from '../../src/api/person';
import { LOOK_FOR_NUMBERS } from '../../src/screens/PhoneLine';
import { GET_A_NUMBER, PhoneCard, PhoneNumbersScreen } from '../../src/screens/PhoneNumbers';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakePhoneLine, fakeServices, renderWithServices } from '../support/render';

const NUMBER = '+14155550100';
const OTHER = '+14155550101';

const role = (slug: string, over: Partial<RolePairing> = {}): RolePairing => ({
  role: slug,
  audience: 'outside',
  default_assistant: slug,
  allowed: [],
  derived: false,
  pick: 'one',
  mix: null,
  ...over,
});
const entry = (over: Partial<PhoneEntry> = {}): PhoneEntry => ({
  number: NUMBER,
  account: 'studio',
  receptionist: 'studio',
  assistant: 'ada',
  allowed: ['ada'],
  company: 'numbers.twilio',
  state: 'live',
  problem: null,
  last_call_at: null,
  ...over,
});

function shown(opts: { numbers?: PhoneEntry[]; roles?: RolePairing[]; person?: Partial<PersonClient> } = {}) {
  const numbers = opts.numbers ?? [];
  const mix = { weights: { ada: 1, bo: 1 }, keep_per_contact: true };
  const roles = opts.roles ?? [
    role('studio', { default_assistant: 'ada', allowed: ['bo'], pick: 'mix', mix }),
    role('annex'),
    role('team', { audience: 'inside' }),
  ];
  const { client } = createFakeClient({
    ...defaultHandlers(),
    'numbers.list': () => ({ numbers: [...numbers] }),
    'roles.show': () => ({ roles }),
    'assistants.list': () => ({ assistants: [] }),
    'receptionist.list': () => ({
      kind: 'done',
      data: {
        receptionists: [
          { slug: 'studio', level: 'screener' },
          { slug: 'annex', level: 'screener' },
        ],
      },
      untrusted: {
        'receptionists[0].brand': { text: 'Example Studio', source: 'operator', truncated: false },
        'receptionists[1].brand': { text: 'Example Annex', source: 'operator', truncated: false },
      },
    }),
  });
  const services = fakeServices({ client, person: opts.person ?? {} });
  renderWithServices(<PhoneNumbersScreen />, services);
  return { numbers };
}

it('gets a number with the company that is connected already, then asks who answers it', async () => {
  const user = userEvent.setup();
  const did: string[] = [];
  const connected = fakePhoneLine({ company: 'Example Phone', connected: true });
  const { numbers } = shown({
    person: {
      phoneLine: async (slug) => (slug === 'studio' ? connected : fakePhoneLine()),
      connectPhone: async () => {
        throw new Error('no key is asked again');
      },
      buyPhoneNumber: async (slug, number) => {
        did.push(`buy ${slug} ${number}`);
        numbers.push(entry({ number, state: 'needs_start' }));
        return { ...connected, number, restart_needed: true };
      },
      answerPhoneNumber: async (from, number, answer) => {
        did.push(`${from} ${number} ${answer.receptionist} ${answer.assistant} ${answer.label}`);
        numbers[0] = entry({ number, receptionist: 'annex', assistant: 'annex', allowed: ['annex'] });
      },
    },
  });
  await user.click(await screen.findByRole('button', { name: GET_A_NUMBER }));
  await user.click(screen.getByRole('button', { name: /^Use it: Example Phone/ }));
  await user.click(screen.getByRole('button', { name: LOOK_FOR_NUMBERS }));
  await user.click(await screen.findByRole('button', { name: `Choose ${OTHER}` }));
  await user.click(screen.getByRole('button', { name: `Buy ${OTHER}` }));

  expect(await screen.findByRole('heading', { name: `3. Who answers ${OTHER}?` })).toBeTruthy();
  const to = screen.getByLabelText('Receptionist');
  expect(within(to).queryByRole('option', { name: /team/ })).toBeNull();
  expect(screen.getByText(/for your team only is not in the list/)).toBeTruthy();
  await user.selectOptions(to, 'annex');
  expect(screen.getByText(/From then on Example Annex answers every call/)).toBeTruthy();
  await user.type(screen.getByLabelText(/^Label/), 'Sales');
  await user.click(screen.getByRole('button', { name: 'Move it to Example Annex' }));
  expect(await screen.findByRole('button', { name: GET_A_NUMBER })).toBeTruthy();
  expect(did).toEqual([`buy studio ${OTHER}`, `studio ${OTHER} annex annex Sales`]);
});

it('shows each number, who takes turns on it, how to call it, and lets one go only after saying what goes on', async () => {
  const user = userEvent.setup();
  const answers: PhoneAnswer[] = [];
  const gone: string[] = [];
  const { numbers } = shown({
    numbers: [
      entry({ last_call_at: '2030-01-02T10:00:00.000Z' }),
      entry({ number: OTHER, state: 'problem', problem: 'The company did not answer.' }),
    ],
    person: {
      answerPhoneNumber: async (_from, _number, answer) => {
        answers.push(answer);
      },
      letPhoneNumberGo: async (_from, number) => {
        if (gone.length === 0) {
          gone.push('refused');
          throw new OperationError('invalid_input', 'studio is on a call. Try again when it has ended.', 400);
        }
        gone.push(number);
        numbers.pop();
      },
    },
  });
  const [first, second] = (await screen.findAllByRole('listitem')).filter((li) => li.className.includes('number-card'));
  if (!first || !second) throw new Error('two numbers expected');
  expect(first.textContent).toContain('2030');
  expect(within(first).getByRole('link', { name: 'Call it now' }).getAttribute('href')).toBe(`tel:${NUMBER}`);
  expect(second.textContent).toContain('Calls do not arrive: The company did not answer.');
  expect(within(second).queryByRole('link', { name: 'Call it now' })).toBeNull();

  await user.click(within(first).getByRole('button', { name: /^Change who answers/ }));
  await user.click(within(first).getByRole('checkbox', { name: 'bo' }));
  await user.click(within(first).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(answers).toEqual([{ receptionist: 'studio', assistant: 'ada', others: ['bo'], label: '' }]),
  );

  await user.click(await screen.findByRole('button', { name: `Let it go: ${OTHER}` }));
  const ask = screen.getByRole('region', { name: `Let ${OTHER} go` });
  expect(ask.textContent).toContain('keeps charging for it until you cancel the number there');
  await user.click(within(ask).getByRole('button', { name: 'Let it go' }));
  expect(await screen.findByText(/is on a call/)).toBeTruthy();
  await user.click(within(ask).getByRole('button', { name: 'Let it go' }));
  await waitFor(() => expect(screen.queryByText(OTHER)).toBeNull());
  expect(gone).toEqual(['refused', OTHER]);
});

it('says why there can be no number when every receptionist works for the team only', async () => {
  shown({ roles: [role('team', { audience: 'inside' })] });
  expect(await screen.findByText(/anybody can call one/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: GET_A_NUMBER })).toBeNull();
});

it('Home offers a number only while there is none', async () => {
  const list = (numbers: PhoneEntry[]) =>
    fakeServices({ client: createFakeClient({ ...defaultHandlers(), 'numbers.list': () => ({ numbers }) }).client });
  const none = renderWithServices(<PhoneCard />, list([]));
  expect((await screen.findByRole('link', { name: GET_A_NUMBER })).getAttribute('href')).toBe('/numbers');
  none.unmount();
  renderWithServices(<PhoneCard />, list([entry()]));
  await waitFor(() => expect(screen.queryByRole('link', { name: GET_A_NUMBER })).toBeNull());
});
