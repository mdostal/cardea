// PANT-3412 (D110): a change that takes a key (a new carrier, calendar or channel) asks for it where the person
// approves it. Each box says what the key is and where to get it; a wrong key is refused in plain words, the box is
// emptied, and the person types it again in place.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import { ApproveHere } from '../../src/app/ApproveHere';
import { WHERE_TO_GET_IT } from '../../src/setup/AdapterKeyForm';
import { fakeServices, renderWithServices } from '../support/render';

it('takes the key with the approval and lets a wrong one be typed again', async () => {
  const user = userEvent.setup();
  const sent: (Record<string, string> | undefined)[] = [];
  renderWithServices(
    <ApproveHere id="approval-with-a-key-0001" />,
    fakeServices({
      person: {
        look: async () => ({
          summary: 'Change the phone carrier of studio.',
          details: [],
          terminal_only: false,
          keys: [
            {
              name: 'numbers.example.API_KEY',
              label: 'Example carrier API key',
              required: true,
              about: 'The key the example carrier gives you.',
              link: 'https://carrier.example/keys',
            },
          ],
        }),
        approve: async (_id, keys) => {
          sent.push(keys);
          if (keys?.['numbers.example.API_KEY'] !== 'invented-good-key') {
            throw new OperationError('invalid_input', 'Type the Example carrier API key first.', 400);
          }
          return { data: {}, untrusted: {} };
        },
      },
    }),
  );
  const box = (await screen.findByLabelText('Example carrier API key')) as HTMLInputElement;
  expect(screen.getByText('The key the example carrier gives you.', { exact: false })).toBeTruthy();
  expect(screen.getByRole('link', { name: WHERE_TO_GET_IT }).getAttribute('href')).toBe('https://carrier.example/keys');

  await user.type(box, 'invented-wrong-key');
  await user.click(screen.getByRole('button', { name: 'Approve' }));
  expect(await screen.findByText('Type the Example carrier API key first.')).toBeTruthy();
  expect(box.value).toBe('');

  await user.type(box, 'invented-good-key');
  await user.click(screen.getByRole('button', { name: 'Approve' }));
  expect(await screen.findByText('Approved. It is in place now.')).toBeTruthy();
  expect(sent).toEqual([
    { 'numbers.example.API_KEY': 'invented-wrong-key' },
    { 'numbers.example.API_KEY': 'invented-good-key' },
  ]);
});

it('a change without a key is approved with one click, as before', async () => {
  const user = userEvent.setup();
  const sent: (Record<string, string> | undefined)[] = [];
  renderWithServices(
    <ApproveHere id="approval-without-key-0001" />,
    fakeServices({
      person: {
        approve: async (_id, keys) => {
          sent.push(keys);
          return { data: {}, untrusted: {} };
        },
      },
    }),
  );
  await user.click(await screen.findByRole('button', { name: 'Approve' }));
  expect(await screen.findByText('Approved. It is in place now.')).toBeTruthy();
  expect(sent).toEqual([{}]);
});
