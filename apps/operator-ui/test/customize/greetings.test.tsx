// PANT-3657: the Greetings part of Customize. Each line and each kind has a switch, ideas are kept only once somebody
// adds them and saves, and one Save asks once for the whole list. The words of a line are text, whatever is in them.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { OperationInput, OperationOutput } from '../../src/api/operations';
import { GreetingsPart, typedLine } from '../../src/customize/GreetingsPart';
import { createFakeClient } from '../support/fake-client';
import { fakeServices } from '../support/render';
import { renderScreen } from '../support/screens';

const operator = (text: string) => ({ text, source: 'operator' as const, truncated: false });
const model = (text: string) => ({ text, source: 'brain' as const, truncated: false });

type Lines = OperationInput<'assistants.greetings.set'>['lines'];
const STORED: Lines = [
  { kind: 'hello', text: 'Hi, {name} here.', on: true, use: 'phone' },
  { kind: 'hello', text: 'Hey, <b>it is</b> {name}.', on: false, use: 'phone' },
  { kind: 'asks_who', text: 'Who is this?', on: true, use: 'phone' },
];

function show(lines: Lines = STORED, asks = false) {
  const saved: OperationInput<'assistants.greetings.set'>[] = [];
  const { client } = createFakeClient({
    'receptionist.list': () => ({
      kind: 'done',
      data: { receptionists: [{ slug: 'studio' }] } as never,
      untrusted: { 'receptionists[0].brand': operator('Example Studio') },
    }),
    'assistants.greetings.show': () => ({
      kind: 'done',
      data: { assistant: 'ada', lines: lines.map(({ kind, on, use }) => ({ kind, on, use, problem: null })), off: [] },
      untrusted: Object.fromEntries(lines.map(({ text }, i) => [`lines[${i}].text`, operator(text)])),
    }),
    'assistants.greetings.suggest': () => ({
      kind: 'done',
      data: {
        assistant: 'ada',
        ideas: [{ kind: 'hello' }, { kind: 'extra' }],
        left_out: 1,
        in_its_manner: true,
      } as OperationOutput<'assistants.greetings.suggest'>,
      untrusted: { 'ideas[0].text': model('{name}, at your disposal.'), 'ideas[1].text': model('Tea is on.') },
    }),
    'assistants.greetings.set': (input) => {
      saved.push(input);
      return asks
        ? {
            kind: 'pending_approval' as const,
            approval: { id: 'a1', summary: 'Ada: new greetings', expires_at: '' },
            untrusted: {},
          }
        : { slug: 'ada', status: 'stored' as const };
    },
  });
  renderScreen(<GreetingsPart assistant="ada" slug="studio" name="Ada" inside={false} audiences={['outside']} />, {
    services: fakeServices({ client }),
  });
  return saved;
}
const kind = (name: string) => within(screen.getByRole('group', { name }));

it('shows each line as it is heard, with a switch for each line and each kind', async () => {
  const saved = show();
  const hello = within(await screen.findByRole('group', { name: 'Hello' }));
  expect(hello.getByRole('checkbox', { name: 'Hi, Ada here.' })).toHaveProperty('checked', true);
  expect(hello.getByRole('checkbox', { name: 'Hey, <b>it is</b> Ada.' })).toHaveProperty('checked', false);
  expect(screen.getByText('Hi, Ada here. Who is this?', { selector: 'strong' })).toBeTruthy();
  // It answers nobody of the team, so those lines would wait; nothing is unsaved yet.
  expect(kind('Offers help').getByText(/does not answer your team now/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save the greetings' })).toBeNull();

  fireEvent.click(hello.getByRole('checkbox', { name: 'Hey, <b>it is</b> Ada.' }));
  fireEvent.click(kind('Asks who is calling').getByRole('checkbox', { name: 'Use these lines' }));
  expect(screen.getByText('Hi, Ada here.', { selector: 'strong' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save the greetings' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toEqual({
    assistant: 'ada',
    lines: STORED.map((line) => ({ ...line, on: true })),
    off: ['asks_who'],
  });
  expect(await screen.findByText(/^Saved\./)).toBeTruthy();
});

it('keeps no idea that was not added, and asks once for the whole list', async () => {
  const saved = show(STORED, true);
  fireEvent.click(await screen.findByRole('button', { name: 'Suggest some' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add: Ada, at your disposal.' }));
  expect(screen.getByRole('button', { name: 'Add: Tea is on.' })).toBeTruthy();
  expect(saved).toEqual([]);
  fireEvent.click(kind('Hello').getByRole('button', { name: 'Remove: Hey, <b>it is</b> Ada.' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save the greetings' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.lines).toEqual([
    STORED[0],
    STORED[2],
    { kind: 'hello', text: '{name}, at your disposal.', on: true, use: 'phone' },
  ]);
  // The question is asked here, and nothing can change under it.
  await waitFor(() => expect(screen.getByRole('group', { name: 'Hello' })).toHaveProperty('disabled', true));
  expect(screen.queryByRole('button', { name: 'Save the greetings' })).toBeNull();
});

it('takes your own line, and a hello always has the name in it', async () => {
  show([]);
  const hello = within(await screen.findByRole('group', { name: 'Hello' }));
  const box = hello.getByRole('textbox');
  const add = hello.getByRole('button', { name: 'Add your own line, hello' });
  fireEvent.change(box, { target: { value: 'Hello there.' } });
  expect(add).toHaveProperty('disabled', true);
  fireEvent.change(box, { target: { value: 'Morning, Ada speaking.' } });
  fireEvent.click(add);
  expect(hello.getByRole('checkbox', { name: 'Morning, Ada speaking.' })).toHaveProperty('checked', true);
  expect(typedLine('hello', ' Morning,  ada speaking. ', 'Ada')).toBe('Morning, {name} speaking.');
  expect(typedLine('extra', 'Ada is in.', 'Ada')).toBe('Ada is in.');
});

// PANT-3754: a line says where it is said, a meeting line is left out of the phone example, and nothing is stored
// until Save.
it('shows where each line is said, and keeps a change of place unsaved until Save', async () => {
  const saved = show([
    { kind: 'hello', text: 'Hi, {name} here.', on: true, use: 'phone' },
    { kind: 'hello', text: 'Hello all, {name} here.', on: true, use: 'meeting' },
  ]);
  const hello = within(await screen.findByRole('group', { name: 'Hello' }));
  const place = (text: string) => hello.getByRole('combobox', { name: `Where it is said: ${text}` });
  expect(place('Hi, Ada here.')).toHaveProperty('value', 'phone');
  expect(place('Hello all, Ada here.')).toHaveProperty('value', 'meeting');
  expect(screen.getByText('Hi, Ada here.', { selector: 'strong' })).toBeTruthy();
  expect(screen.getByText(/Nothing changes until you press Save the greetings/)).toBeTruthy();

  fireEvent.change(place('Hi, Ada here.'), { target: { value: 'both' } });
  expect(screen.getByText(/nothing changes until you save/)).toBeTruthy();
  expect(saved).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Save the greetings' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.lines.map((line) => line.use)).toEqual(['both', 'meeting']);
});
