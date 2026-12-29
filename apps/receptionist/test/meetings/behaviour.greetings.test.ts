// PANT-3657: a receptionist with greetings of its own opens a meeting with one of them, picked as it joins. Whoever
// joins later hears the hello and what is kept, not the whole greeting again. Only its meeting lines are said there;
// with none, the meeting's own opening line is (PANT-3754).
import { afterEach, expect, it } from 'vitest';
import { writeGreetings } from '../../src/assistants/store.js';
import { SLUG } from '../support/fake-providers.js';
import { type BehaviourHome, behaviourHome, talk } from './behaviour-rig.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const KEPT = 'I take notes. Say "stop recording" and I stop.';

it('picks one greeting on joining, and a later joiner hears only its hello', async () => {
  h = await behaviourHome({
    decisions: [talk('Thank you.')],
    settings: { 'meetings.listen': 'addressed', 'meetings.greet_arrivals': 'false' },
  });
  await writeGreetings(h.home, SLUG, {
    lines: [
      { kind: 'hello', text: 'Hi, {name} here.', on: true, use: 'meeting' },
      { kind: 'hello', text: 'Hey, it is {name}.', on: true, use: 'both' },
      { kind: 'hello', text: 'Hello, {name}, I ran to this phone.', on: true, use: 'phone' },
      { kind: 'extra', text: 'Lovely room.', on: true, use: 'meeting' },
      { kind: 'asks_who', text: 'Who do I have the pleasure with?', on: true, use: 'meeting' },
      { kind: 'offers_help', text: 'What do you need?', on: true, use: 'both' },
    ],
    off: [],
  });
  await h.arrive();
  const opening = h.spoken()[0] as string;
  const hello = /^(Hi, Example Studio here\.|Hey, it is Example Studio\.)/.exec(opening)?.[0] as string;
  expect(opening.startsWith(`${hello} ${KEPT} Lovely room.`)).toBe(true);
  expect(opening).not.toContain('What do you need?');
  expect(opening).not.toContain('How can I help');

  await h.chatter(10);
  h.media().signal('participant_joined');
  await h.pass(5_000);
  expect(h.spoken().slice(1)).toEqual([`${hello} ${KEPT}`]);
  await h.leave();
  const { lines } = await h.record();
  expect(lines[0]).toMatchObject({ role: 'assistant', text: opening });
});

it('says the meeting opening line when every greeting is for the phone', async () => {
  h = await behaviourHome({
    decisions: [talk('Thank you.')],
    settings: {
      'meetings.listen': 'addressed',
      'meetings.greet_arrivals': 'false',
      'meetings.opening_line': 'Hello, this is the front desk.',
    },
  });
  await writeGreetings(h.home, SLUG, {
    lines: [
      { kind: 'hello', text: 'Hello, {name}, I ran to this phone.', on: true, use: 'phone' },
      { kind: 'offers_help', text: 'What are we building?', on: true, use: 'phone' },
    ],
    off: [],
  });
  await h.arrive();
  const opening = h.spoken()[0] as string;
  expect(opening.startsWith('Hello, this is the front desk.')).toBe(true);
  expect(opening).not.toContain('phone');
  expect(opening).not.toContain('What are we building?');
  await h.leave();
});
