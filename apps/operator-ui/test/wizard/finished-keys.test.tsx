// PANT-3319, PANT-3397, PANT-3412: the finished page puts a missing key first; every key is given right there, and
// the terminal command is the second way.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { OperationError } from '../../src/api/client';
import { SAVE_ADAPTER_KEY, WHERE_TO_GET_IT } from '../../src/setup/AdapterKeyForm';
import { SAVE_KEY } from '../../src/setup/ModelKeyForm';
import { FINISHED_TITLE, Finished, KEYS_TITLE, MODEL_TITLE, TALK_NEEDS_KEY } from '../../src/wizard/Finished';
import { fakeServices, renderWithServices } from '../support/render';

const COMMAND = 'cardea settings wizard studio llm';

it('takes every key here, the terminal second; a wrong one is corrected in place; ready only when none is left', async () => {
  const user = userEvent.setup();
  const keys = [
    { adapter: 'llm.example', command: COMMAND },
    { adapter: 'numbers.example', command: 'cardea settings wizard studio numbers' },
  ];
  const tries: string[] = [];
  const view = renderWithServices(
    <Finished slug="studio" browserVoice={false} next={null} keys={keys} />,
    fakeServices({
      person: {
        giveKeys: async (receptionist, adapter, typed) => {
          tries.push(`${receptionist} ${adapter} ${Object.keys(typed).join(',')}`);
          if (typed.API_KEY !== 'invented-good-key') {
            throw new OperationError('invalid_input', 'Example carrier did not accept that key. Copy it again.', 400);
          }
          return { stored: true, checked: true };
        },
      },
    }),
  );
  expect(screen.getByRole('heading', { name: KEYS_TITLE })).toBeTruthy();
  await user.type(await screen.findByLabelText('Example API key'), 'invented-key');
  await user.click(screen.getByRole('button', { name: SAVE_KEY }));
  await waitFor(() => expect(screen.queryByLabelText('Example API key')).toBeNull());
  expect(screen.getByRole('heading', { name: KEYS_TITLE })).toBeTruthy();

  // The carrier's key: a box with one sentence and a link from the adapter, and the command as the second way.
  const list = screen.getByRole('list', { name: 'Keys still needed' });
  const box = await screen.findByLabelText('Example carrier API key');
  expect(list.textContent).toContain('The key the example carrier gives you.');
  expect(screen.getByRole('link', { name: WHERE_TO_GET_IT }).getAttribute('href')).toBe('https://carrier.example/keys');
  const terminal = within(list).getAllByText('At a terminal')[0]?.closest('details');
  expect(terminal?.open).toBe(false);
  expect(terminal?.textContent).toContain('cardea settings wizard studio numbers');
  await user.type(box, 'invented-wrong-key');
  await user.click(screen.getByRole('button', { name: `${SAVE_ADAPTER_KEY}: Example carrier` }));
  expect(await screen.findByText('Example carrier did not accept that key. Copy it again.')).toBeTruthy();
  // Typed again in the same box, which the page emptied.
  expect((box as HTMLInputElement).value).toBe('');
  await user.type(box, 'invented-good-key{Enter}');
  expect(await screen.findByRole('heading', { name: FINISHED_TITLE })).toBeTruthy();
  expect(tries).toEqual(['studio numbers.example API_KEY', 'studio numbers.example API_KEY']);
  view.unmount();

  // The other roles name the same key: one entry here serves them all.
  const two = [...keys.slice(0, 1), { adapter: 'llm.example', command: 'cardea settings wizard studio-sales llm' }];
  const both = renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={two} />);
  await user.type(await screen.findByLabelText('Example API key'), 'invented-key{Enter}');
  expect(await screen.findByRole('heading', { name: FINISHED_TITLE })).toBeTruthy();
  both.unmount();

  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} />);
  expect(screen.getByRole('heading', { name: FINISHED_TITLE })).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Keys still needed' })).toBeNull();
});

it('names every role that was made and offers a call with each (PANT-3395)', () => {
  const made = [
    { slug: 'studio', role: 'Front desk', assistants: ['Nora'], key_commands: [] },
    { slug: 'studio-sales', role: 'Sales', assistants: ['Ada', 'Nora'], key_commands: [] },
  ];
  const view = renderWithServices(<Finished slug="studio" browserVoice={false} next={null} made={made} />);
  const list = screen.getByRole('list', { name: 'What was made' });
  expect(list.textContent).toContain('Front desk: Nora');
  expect(list.textContent).toContain('Sales: Ada, Nora');
  // Each role is a card to call, by its first assistant's name (PANT-3518).
  const cards = screen.getByRole('region', { name: 'Call your assistants' });
  expect(within(cards).getByRole('article', { name: 'Nora' }).textContent).toContain('Front desk');
  expect(within(cards).getByRole('article', { name: 'Ada' }).textContent).toContain('Sales');
  view.unmount();

  // Without a model there is nobody to talk to yet: the page says what to do instead of offering a talk.
  renderWithServices(
    <Finished
      slug="studio"
      browserVoice={false}
      next={null}
      made={made}
      modelSkipped
      later={['Phone', 'Calendar and other tools']}
    />,
  );
  expect(screen.getByRole('heading', { name: MODEL_TITLE })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Set up the AI model' }).getAttribute('href')).toBe(
    '/settings/reconfigure/llm',
  );
  expect(screen.getByRole('list', { name: 'Left for later' }).textContent).toContain('Phone');
  expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings');
  expect(screen.queryByRole('button', { name: TALK_NEEDS_KEY })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Call your assistants' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Who do you want to talk to?' })).toBeNull();
});
