// PANT-3613 (s27-words): the first time the Assistants page opens, one sentence says what a receptionist, an
// assistant and a role are; once put away it stays away in this browser.
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { THREE_WORDS, THREE_WORDS_KEY } from '../../src/screens/ThreeWords';
import { createFakeClient } from '../support/fake-client';
import { fakeServices, renderApp } from '../support/render';

const handlers = {
  'roles.show': () => ({ roles: [] }),
  'assistants.list': () => ({ kind: 'done' as const, data: { assistants: [] }, untrusted: {} }),
};

beforeEach(() => window.localStorage.removeItem(THREE_WORDS_KEY));
afterEach(() => window.localStorage.removeItem(THREE_WORDS_KEY));

it('says in one sentence what a receptionist, an assistant and a role are, the first time', async () => {
  const user = userEvent.setup();
  const { client } = createFakeClient(handlers);
  renderApp({ path: '/roles', services: fakeServices({ client }) });
  const note = await screen.findByRole('complementary', { name: 'What the words mean' });
  expect(note.querySelector('p')?.textContent).toBe(THREE_WORDS);
  // One sentence that names all three, and the face and manner an assistant has.
  expect(THREE_WORDS.match(/[.!?](\s|$)/g)).toHaveLength(1);
  for (const word of ['A receptionist is', 'an assistant is', 'a role is', 'a manner', 'a face']) {
    expect(THREE_WORDS).toContain(word);
  }
  expect(THREE_WORDS).not.toMatch(/persona|character/i);

  await user.click(screen.getByRole('button', { name: 'Got it' }));
  expect(screen.queryByRole('complementary', { name: 'What the words mean' })).toBeNull();
  cleanup();

  renderApp({ path: '/roles', services: fakeServices({ client }) });
  await screen.findByRole('heading', { name: 'Assistants', level: 1 });
  expect(screen.queryByRole('complementary', { name: 'What the words mean' })).toBeNull();
});
