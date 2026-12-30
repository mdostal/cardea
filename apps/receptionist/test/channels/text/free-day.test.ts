// s46-free-day (PANT-4344): the free times are known before the reply is written, and are told in our words.
import { expect, it, onTestFinished } from 'vitest';
import { serveDiary } from '../../../src/outgoing/diary.js';
import { textRig } from './rig.js';

it('whoever writes the reply is told which day is free before it is written, and only when that was asked', async () => {
  const rig = await textRig({ freeDay: true, ownSalt: true });
  onTestFinished(() => rig.close());
  onTestFinished(
    serveDiary(rig.home, async () => [{ name: 'the calendar of studio (calendar.fake)', busy: [], meetings: [] }]),
  );
  const told = () => JSON.stringify(rig.model.requests.at(-1));
  await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Can we talk next week?' });
  expect(rig.errors).toEqual([]);
  expect(rig.model.requests.length).toBeGreaterThan(0);
  expect(told()).not.toMatch(/without a day/);
  await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Does 2 PM work?' });
  // The clock of the rig stands at the turn of 1970: a Wednesday evening in Chicago.
  expect(told()).toMatch(/it is free on: Mon, Jan 5, 2:00–2:30 PM CT/);
  await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Thank you.' });
  expect(told()).not.toMatch(/it is free on/);
});
