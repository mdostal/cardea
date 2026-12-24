// PANT-3319: the finished page puts a missing key first, with the command that gives it at a terminal.
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FINISHED_TITLE, Finished, KEYS_TITLE, MODEL_TITLE, TALK_LABEL } from '../../src/wizard/Finished';
import { renderWithServices } from '../support/render';

const COMMAND = 'cardea settings wizard studio llm';

it('names the command of each key still needed, and says ready only when none is', () => {
  const view = renderWithServices(<Finished slug="studio" browserVoice={false} next={null} keyCommands={[COMMAND]} />);
  expect(screen.getByRole('heading', { name: KEYS_TITLE })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Keys still needed' }).textContent).toContain(COMMAND);
  view.unmount();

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
