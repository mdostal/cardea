// PANT-3665: the operator's own phone on the Phone line page. The code goes out once and leaves its box; the page
// shows the server's masked number, why no call is possible, how the last call went and what was said, as text.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import type { OperatorPhone, OperatorPhoneAsk } from '../../src/api/person';
import { CALL_NOW, CONFIRM_CALL, OWN_PHONE_TITLE, YourOwnPhone } from '../../src/screens/YourOwnPhone';
import { fakeOperatorPhone, fakeServices, renderWithServices } from '../support/render';

function shown(first: Partial<OperatorPhone>, after: (ask: OperatorPhoneAsk) => Partial<OperatorPhone> = () => first) {
  const asked: OperatorPhoneAsk[] = [];
  renderWithServices(
    <YourOwnPhone />,
    fakeServices({
      person: {
        operatorPhone: async (ask) => {
          if (ask === undefined) return fakeOperatorPhone(first);
          asked.push(ask);
          return fakeOperatorPhone(after(ask));
        },
      },
    }),
  );
  return asked;
}
const last = (over: Partial<NonNullable<OperatorPhone['last']>>): OperatorPhone['last'] => ({
  purpose: 'status',
  state: 'done',
  at: '2030-01-07T10:00:00.000Z',
  lines: [],
  follow_ups: [],
  ...over,
});

it('sends the number and the code once, empties the code box and shows that the phone rings', async () => {
  const user = userEvent.setup();
  const asked = shown({}, () => ({ waiting: '•••• 88', last: last({ purpose: 'confirm', state: 'ringing' }) }));
  await user.type(await screen.findByLabelText(/Your number/), '+1 (415) 555-0188');
  const code = screen.getByLabelText(/four digits/) as HTMLInputElement;
  await user.type(code, '4711');
  await user.click(screen.getByRole('button', { name: CONFIRM_CALL }));
  expect(await screen.findByText('Your phone is ringing now.')).toBeTruthy();
  expect(asked).toEqual([{ number: '+14155550188', code: '4711' }]);
  expect(code.value).toBe('');
  expect(document.body.textContent).toContain('Not confirmed yet: •••• 88');
});

it('calls now, and says what is missing before any call', async () => {
  const user = userEvent.setup();
  const asked = shown({ number: '•••• 88' });
  await user.click(await screen.findByRole('button', { name: CALL_NOW }));
  expect(asked).toEqual([{ call: 'now' }]);
});

it('offers no call while something is missing, and calls again only after the person allows it', async () => {
  const user = userEvent.setup();
  const asked = shown({ number: '•••• 88', problem: 'studio still needs a voice.', locked: true });
  expect((await screen.findByRole('button', { name: CALL_NOW })).hasAttribute('disabled')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Allow calls again' }));
  expect(asked).toEqual([{ allow: true }]);
});

it('shows what was said as text and what is kept for the agents', async () => {
  shown({
    number: '•••• 88',
    last: last({
      lines: [{ who: 'operator', text: '<img src=x onerror=alert(1)>' }],
      follow_ups: [{ kind: 'question', text: 'What did it cost?' }],
    }),
  });
  expect(await screen.findByText('What did it cost?')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  expect(document.body.textContent).toContain('<img src=x onerror=alert(1)>');
});

it('is not there for a session that does not reach the whole install', async () => {
  renderWithServices(
    <YourOwnPhone />,
    fakeServices({
      person: {
        operatorPhone: async () => {
          throw new OperationError('forbidden', 'No.', 403);
        },
      },
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByText(OWN_PHONE_TITLE)).toBeNull();
});
