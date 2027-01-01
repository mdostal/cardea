// PANT-3521: every phone number on one screen, who answers each, and getting another with the phone company that is
// connected already. Moving and letting go say what happens; a receptionist for the team only is never offered.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { PhoneEntry, RolePairing } from '../../src/api/operations';
import type { PersonClient, PhoneAnswer } from '../../src/api/person';
import { ReceptionistsProvider } from '../../src/app/receptionists';
import { readable } from '../../src/screens/PhoneLine';
import { GET_A_NUMBER, PhoneCard, PhoneNumbersScreen } from '../../src/screens/PhoneNumbers';
import { answering } from '../support/answering';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { fakePhoneLine, fakeServices, renderWithServices } from '../support/render';

const NUMBER = '+14155550100';
const OTHER = '+14155550101';
const NUMBER_SHOWN = '+1 415 555 0100';
const OTHER_SHOWN = '+1 415 555 0101';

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
  id: 'ln_1',
  number: NUMBER,
  account: 'studio',
  receptionist: 'studio',
  assistant: 'ada',
  allowed: ['ada'],
  company: 'numbers.twilio',
  state: 'live',
  problem: null,
  last_call_at: null,
  name_lookup: false,
  ...over,
});

function shown(
  opts: { off?: string[]; numbers?: PhoneEntry[]; roles?: RolePairing[]; person?: Partial<PersonClient> } = {},
) {
  const numbers = opts.numbers ?? [];
  const mix = { weights: { ada: 1, bo: 1 }, keep_per_contact: true };
  const roles = opts.roles ?? [
    role('studio', { default_assistant: 'ada', allowed: ['bo'], pick: 'mix', mix }),
    role('annex'),
    role('team', { audience: 'inside' }),
  ];
  const switched = answering(opts.off);
  const { client } = createFakeClient({
    ...defaultHandlers(),
    ...switched.handlers,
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
        'receptionists[0].name': { text: 'Front desk', source: 'operator', truncated: false },
        'receptionists[1].name': { text: 'Sales line', source: 'operator', truncated: false },
        'receptionists[0].brand': { text: 'Example Studio', source: 'operator', truncated: false },
        'receptionists[1].brand': { text: 'Example Studio', source: 'operator', truncated: false },
      },
    }),
  });
  const services = fakeServices({ client, person: { ...switched.person, ...opts.person } });
  renderWithServices(
    <ReceptionistsProvider>
      <PhoneNumbersScreen />
    </ReceptionistsProvider>,
    services,
  );
  return { numbers, sent: switched.sent };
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
  await user.click(await screen.findByRole('button', { name: 'Choose (415) 555-0101' }));
  await user.click(screen.getByRole('button', { name: 'Buy (415) 555-0101' }));

  expect(await screen.findByRole('heading', { name: `3. Who answers ${OTHER_SHOWN}?` })).toBeTruthy();
  const to = screen.getByLabelText('Receptionist');
  expect(within(to).queryByRole('option', { name: /team/ })).toBeNull();
  // Two receptionists of one company are told apart by their own names.
  expect(
    within(to)
      .getAllByRole('option')
      .map((one) => one.textContent),
  ).toEqual(['Front desk', 'Sales line']);
  expect(screen.getByText(/for your team only is not in the list/)).toBeTruthy();
  await user.selectOptions(to, 'annex');
  expect(screen.getByText(/From then on Sales line answers every call/)).toBeTruthy();
  await user.type(screen.getByLabelText(/^Label/), 'Sales');
  await user.click(screen.getByRole('button', { name: 'Move it to Sales line' }));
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
  expect(within(first).getByRole('heading', { name: NUMBER_SHOWN })).toBeTruthy();
  expect(first.textContent).toContain('Front desk');
  expect(first.textContent).toContain('Live. Calls arrive.');
  await user.click(within(first).getByRole('button', { name: `Copy: ${NUMBER_SHOWN}` }));
  expect(await navigator.clipboard.readText()).toBe(NUMBER);
  expect(within(first).getByRole('button', { name: `Copied: ${NUMBER_SHOWN}` }).textContent).toBe('Copied');
  expect(within(first).getByRole('link', { name: 'Call it now' }).getAttribute('href')).toBe(`tel:${NUMBER}`);
  expect(second.textContent).toContain('Calls do not arrive: The company did not answer.');
  expect(within(second).queryByRole('link', { name: 'Call it now' })).toBeNull();

  await user.click(within(first).getByRole('button', { name: /^Change who answers/ }));
  await user.click(within(first).getByRole('checkbox', { name: 'bo' }));
  await user.click(within(first).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(answers).toEqual([{ receptionist: 'studio', assistant: 'ada', others: ['bo'], label: '' }]),
  );

  await user.click(await screen.findByRole('button', { name: `Let it go: ${OTHER_SHOWN}` }));
  const ask = screen.getByRole('region', { name: `Let ${OTHER_SHOWN} go` });
  expect(ask.textContent).toContain('keeps charging for it until you cancel the number there');
  await user.click(within(ask).getByRole('button', { name: 'Let it go' }));
  expect(await screen.findByText(/is on a call/)).toBeTruthy();
  await user.click(within(ask).getByRole('button', { name: 'Let it go' }));
  await waitFor(() => expect(screen.queryByText(OTHER_SHOWN)).toBeNull());
  expect(gone).toEqual(['refused', OTHER]);
});

it("looks up callers' registered names only once turned on, after saying the phone company bills each call", async () => {
  const user = userEvent.setup();
  const asked: string[] = [];
  const { numbers } = shown({
    numbers: [entry(), entry({ number: '+447700900123', company: 'numbers.plivo' })],
    person: {
      lookUpNames: async (_from, number, on) => {
        asked.push(`${number} ${on}`);
        numbers[0] = entry({ name_lookup: on });
      },
    },
  });
  const [us, uk] = (await screen.findAllByRole('listitem')).filter((li) => li.className.includes('number-card'));
  if (!us || !uk) throw new Error('two numbers expected');
  // Off unless turned on, with what it costs beside it.
  expect(us.querySelector('[data-name-lookup]')?.getAttribute('data-name-lookup')).toBe('off');
  expect(us.textContent).toContain('bills each call while this is on');
  // Outside the US the phone company looks up no names, so it is not offered.
  expect(uk.querySelector('[data-name-lookup]')).toBeNull();
  expect(within(uk).queryByRole('button', { name: /Look up callers' names/ })).toBeNull();

  await user.click(within(us).getByRole('button', { name: `Look up callers' names: ${NUMBER_SHOWN}` }));
  const ask = screen.getByRole('region', { name: `Look up callers' registered names: ${NUMBER_SHOWN}` });
  expect(ask.textContent).toContain('bills each call');
  expect(ask.textContent).toContain('not proof of who is calling');
  await user.click(within(ask).getByRole('button', { name: 'Leave it off' }));
  expect(asked).toEqual([]);

  await user.click(within(us).getByRole('button', { name: `Look up callers' names: ${NUMBER_SHOWN}` }));
  await user.click(
    within(screen.getByRole('region', { name: /registered names/ })).getByRole('button', { name: 'Turn it on' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: `Stop looking up names: ${NUMBER_SHOWN}` })).toBeTruthy(),
  );
  await user.click(screen.getByRole('button', { name: `Stop looking up names: ${NUMBER_SHOWN}` }));
  await waitFor(() => expect(asked).toEqual([`${NUMBER} true`, `${NUMBER} false`]));
});

it('claims no calls while its receptionist is switched off, and switches it on with ask, then approve', async () => {
  const user = userEvent.setup();
  const { sent } = shown({ numbers: [entry()], off: ['studio'] });
  expect(await screen.findByText('Connected, but Front desk is not answering people yet')).toBeTruthy();
  expect(screen.queryByText('Live. Calls arrive.')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Call it now' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Switch answering on' }));
  const yes = await screen.findByRole('button', { name: 'Approve' });
  expect(sent).toEqual([{ slug: 'studio', key: 'response_rules.may_respond', value: 'true' }]);
  expect(screen.queryByText('Live. Calls arrive.')).toBeNull();
  await user.click(yes);
  expect(await screen.findByText('Live. Calls arrive.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Call it now' })).toBeTruthy();
});

it('groups a number so a person can read it out, and leaves anything else alone', () => {
  expect(
    ['+15550100199', '+442079460123', '+351212345678', '+33123456789', 'sip:desk@example.com'].map(readable),
  ).toEqual(['+1 555 010 0199', '+44 207 946 0123', '+351 212 345 678', '+33 123 456 789', 'sip:desk@example.com']);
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

// PANT-3614: a number answered by somebody else than its role says it in words, with a line to where the role is set.
it('says in words when a number is answered by somebody else than its role says, and leads to the Assistants page', async () => {
  shown({
    numbers: [
      entry({ assistant: 'bo', allowed: ['bo'] }),
      entry({ number: OTHER, receptionist: 'annex', assistant: 'annex', allowed: [] }),
    ],
    roles: [role('studio', { default_assistant: 'ada' }), role('annex')],
  });
  const cards = (await screen.findAllByRole('listitem')).filter((li) => li.className.includes('number-card'));
  const [first, second] = cards;
  if (!first || !second) throw new Error('two numbers expected');
  const line = first.querySelector('[data-unlike-role]');
  expect(line?.textContent).toBe(
    'bo answers this number, while for Front desk the role says ada answers. Change who does the role under Assistants',
  );
  expect(
    within(first).getByRole('link', { name: 'Change who does the role under Assistants' }).getAttribute('href'),
  ).toBe('/roles?role=studio');
  // A number answered as its role says needs no words.
  expect(second.querySelector('[data-unlike-role]')).toBeNull();
});
