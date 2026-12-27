// An assistant as somebody you call (PANT-3518): name, what it does, a large "Call" button, and a plain line when it
// knows nothing about the company yet.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CallCard } from '../../src/talk/CallCard';
import { knowsNothingLine } from '../../src/talk/knows';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

function card(count: number, missing?: 'speech_key') {
  const { client, calls } = createFakeClient({
    'talk.voice': () => (missing ? { configured: false, missing } : { configured: true }),
    'knowledge.list': () => ({ count }),
  });
  renderScreen(<CallCard slug="desk" name="Emily" does="Takes messages" company="Example Studio" />, {
    services: fakeServices({ client }),
  });
  return { calls, card: screen.getByRole('article', { name: 'Emily' }) };
}

describe('the call card', () => {
  it('shows the name, what it does and a large Call button; typing is small', async () => {
    const { card: one } = card(1);
    expect(within(one).getByText('Takes messages')).toBeTruthy();
    const call = await within(one).findByRole('button', { name: 'Call Emily' });
    expect(call.className).toContain('btn-call');
    expect(within(one).getByRole('button', { name: 'Talk by typing' }).className).toContain('btn-quiet');
  });

  it('says plainly when the assistant knows nothing about the company yet', async () => {
    const { card: one, calls } = card(0);
    expect(await within(one).findByText(knowsNothingLine('Emily', 'Example Studio'))).toBeTruthy();
    expect(knowsNothingLine('Emily', 'Example Studio')).toBe(
      'Emily cannot answer about Example Studio yet: nobody has told it what you do.',
    );
    expect(calls.find((c) => c.name === 'knowledge.list')?.input).toEqual({ slug: 'desk' });
  });

  it('says nothing about knowledge when something is stored', async () => {
    const { card: one, calls } = card(1);
    await waitFor(() => expect(calls.map((c) => c.name)).toContain('knowledge.list'));
    await within(one).findByRole('button', { name: 'Call Emily' });
    expect(within(one).queryByText(/cannot answer about/)).toBeNull();
  });

  it('when voice cannot run, the large button says what is missing', async () => {
    const { card: one } = card(1, 'speech_key');
    expect(await within(one).findByRole('button', { name: 'Paste the speech key to call Emily' })).toBeTruthy();
  });
});

it('quotes the saved first words as text beside the named initial', async () => {
  const { client } = createFakeClient({
    'settings.show': () => ({
      receptionist: 'desk',
      revision: 1,
      adapters: [],
      settings: [{ setting: 'calls.opening_line', value: 'Hi, {name} at <b>{answers_for}</b>.' }],
    }),
  });
  renderScreen(<CallCard slug="desk" name="Emily" company="Studio" />, { services: fakeServices({ client }) });
  const one = screen.getByRole('article', { name: 'Emily' });
  expect(one.querySelector('.portrait-initial')?.textContent).toBe('E');
  await waitFor(() => expect(one.querySelector('blockquote')?.textContent).toContain('Hi, Emily at <b>Studio</b>.'));
});
