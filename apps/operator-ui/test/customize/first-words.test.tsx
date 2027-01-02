// PANT-3609 (D136): what it says first is chosen on the page. "Automated assistant" is off until somebody turns it on,
// and what is saved is the line with {name} in it, so it holds for whoever answers.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FirstWordsPart, readyLines, withAutomated } from '../../src/customize/FirstWordsPart';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

function show(stored: string, inside = false) {
  const asked: unknown[] = [];
  const { client } = createFakeClient({
    'settings.show': () => ({
      receptionist: 'studio',
      revision: 1,
      adapters: [],
      settings: [
        { setting: 'calls.opening_line', value: stored },
        { setting: 'meetings.opening_line', value: 'default' },
      ],
    }),
    'receptionist.list': () => ({
      kind: 'done',
      data: { receptionists: [{ slug: 'studio' }] } as never,
      untrusted: { 'receptionists[0].brand': { text: 'Example Studio', source: 'operator', truncated: false } },
    }),
    'settings.set': (input) => {
      asked.push(input);
      return { receptionist: 'studio', setting: 'calls.opening_line', changed: true, revision: 2, next: '' };
    },
  });
  renderScreen(<FirstWordsPart slug="studio" name="Emily" inside={inside} />, { services: fakeServices({ client }) });
  return asked;
}
const call = async () => within((await screen.findByRole('group', { name: 'On a call' })).parentElement as HTMLElement);

it('starts on the plain line, never on "automated assistant"', async () => {
  const asked = show('default');
  const part = await call();
  const first = part.getByRole('radio', { name: 'Hello, this is Emily with Example Studio. Who am I speaking with?' });
  expect(first).toHaveProperty('checked', true);
  expect(part.getByRole('checkbox')).toHaveProperty('checked', false);
  for (const where of ['calls', 'meetings'] as const) {
    for (const inside of [true, false]) {
      for (const line of readyLines(where, inside)) expect(line).not.toMatch(/automated|\bAI\b/);
    }
  }
  // Asked whether it is a person, the default says it plainly (PANT-4924): "I'm {name}, an AI assistant for ...".
  const [answer, ...others] = readyLines('asked', true);
  expect(answer).toContain("I'm {name}, an AI assistant for {answers_for}.");
  for (const line of others) expect(line).not.toMatch(/automated|\bAI\b/);
  expect(part.queryByRole('button', { name: 'Use this line' })).toBeNull();

  fireEvent.click(part.getByRole('radio', { name: /^Thanks for calling Example Studio, this is Emily/ }));
  fireEvent.click(part.getByRole('button', { name: 'Use this line' }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toEqual({
    slug: 'studio',
    key: 'calls.opening_line',
    value: 'Thanks for calling {answers_for}, this is {name}. How can I help?',
  });
});

it('says it up front only when switched on, and shows the words before they are used', async () => {
  const asked = show('default');
  const part = await call();
  fireEvent.click(part.getByRole('checkbox'));
  expect(part.getAllByText(/I am an automated assistant\./)).toHaveLength(3);
  fireEvent.click(part.getByRole('button', { name: 'Use this line' }));
  await waitFor(() =>
    expect(asked[0]).toMatchObject({
      value: 'Hello, this is {name} with {answers_for}. I am an automated assistant. Who am I speaking with?',
    }),
  );
});

it('keeps your own words', async () => {
  show('Good day, {name} speaking.');
  const part = await call();
  expect(part.getByRole('radio', { name: 'My own words' })).toHaveProperty('checked', true);
  expect(part.getByRole('textbox')).toHaveProperty('value', 'Good day, {name} speaking.');
});

it('puts the sentence in and takes it out again', () => {
  const line = 'Hi, {name} here. What do you need?';
  expect(withAutomated(withAutomated(line, true), true)).toBe(
    'Hi, {name} here. I am an automated assistant. What do you need?',
  );
  expect(withAutomated(withAutomated(line, true), false)).toBe(line);
  expect(withAutomated('Hello', true)).toBe('Hello. I am an automated assistant.');
});

it('answers "are you a real person?" in the operator\'s words (PANT-3621)', async () => {
  const asked = show('default');
  const group = await screen.findByRole('group', { name: 'If somebody asks whether it is a real person' });
  const part = within(group.parentElement as HTMLElement);
  expect(part.getByRole('radio', { name: /^No, I'm not a person\. I'm Emily/ })).toHaveProperty('checked', true);
  expect(part.queryByRole('checkbox')).toBeNull();
  fireEvent.click(part.getByRole('radio', { name: 'My own words' }));
  fireEvent.change(part.getByRole('textbox'), { target: { value: 'Not a person, but nearly as charming.' } });
  fireEvent.click(part.getByRole('button', { name: 'Use this answer' }));
  await waitFor(() =>
    expect(asked[0]).toEqual({
      slug: 'studio',
      key: 'calls.person_answer',
      value: 'Not a person, but nearly as charming.',
    }),
  );
});
