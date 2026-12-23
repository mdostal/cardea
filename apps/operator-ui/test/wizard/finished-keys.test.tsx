// PANT-3319: the finished page puts a missing key first, with the command that gives it at a terminal.
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FINISHED_TITLE, Finished, KEYS_TITLE } from '../../src/wizard/Finished';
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
