// PANT-3319, PANT-3397: the finished page puts a missing key first; the model's is given right there.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { SAVE_KEY } from '../../src/setup/ModelKeyForm';
import { FINISHED_TITLE, Finished, KEYS_TITLE, MODEL_TITLE, TALK_LABEL } from '../../src/wizard/Finished';
import { renderWithServices } from '../support/render';

const COMMAND = 'cardea settings wizard studio llm';

it('takes the key of the model here, names the command of any other, and says ready only when none is left', async () => {
  const user = userEvent.setup();
  const keys = [
    { adapter: 'llm.example', command: COMMAND },
    { adapter: 'numbers.example', command: 'cardea settings wizard studio numbers' },
  ];
  const view = renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keys={keys} />);
  expect(screen.getByRole('heading', { name: KEYS_TITLE })).toBeTruthy();
  await user.type(await screen.findByLabelText('Example API key'), 'invented-key');
  const list = screen.getByRole('list', { name: 'Keys still needed' });
  expect(list.textContent).toBe('cardea settings wizard studio numbers');
  await user.click(screen.getByRole('button', { name: SAVE_KEY }));
  await waitFor(() => expect(screen.queryByLabelText('Example API key')).toBeNull());
  expect(screen.getByRole('heading', { name: KEYS_TITLE })).toBeTruthy();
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

it('names every role that was made and offers a talk with each (PANT-3395)', () => {
  const made = [
    { slug: 'studio', role: 'Front desk', assistants: ['Nora'], key_commands: [] },
    { slug: 'studio-sales', role: 'Sales', assistants: ['Ada', 'Nora'], key_commands: [] },
  ];
  const view = renderWithServices(<Finished slug="studio" browserVoice={false} next={null} made={made} />);
  const list = screen.getByRole('list', { name: 'What was made' });
  expect(list.textContent).toContain('Front desk: Nora');
  expect(list.textContent).toContain('Sales: Ada, Nora');
  const who = screen.getByRole('group', { name: 'Who do you want to talk to?' });
  expect(who.textContent).toContain('Ada, Sales');
  expect((screen.getByRole('radio', { name: 'Nora, Front desk' }) as HTMLInputElement).checked).toBe(true);
  view.unmount();

  // Without a model there is nobody to talk to yet: the page says what to do instead of offering a talk.
  renderWithServices(<Finished slug="studio" browserVoice={false} next={null} made={made} modelCommand={COMMAND} />);
  expect(screen.getByRole('heading', { name: MODEL_TITLE })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Set up the AI model' }).textContent).toBe(COMMAND);
  expect(screen.queryByRole('button', { name: TALK_LABEL })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Who do you want to talk to?' })).toBeNull();
});
