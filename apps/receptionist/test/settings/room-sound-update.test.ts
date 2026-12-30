// PANT-4293: what an install stored for the old, louder clips means after an update.
import { expect, it } from 'vitest';
import { roomSoundOf, settingsDocument } from '../../src/settings/schema.js';

const read = (room_sound: unknown) => roomSoundOf({ room_sound: settingsDocument.shape.room_sound.parse(room_sound) });

it.each([
  ['home', 'home'],
  ['coffee_shop', 'coffee_shop'],
  ['office', 'office'],
  ['traffic', 'fan'],
  ['music', 'fan'],
  ['call_centre', 'office'],
  ['random', 'random'],
  ['none', 'none'],
])('an install set to %s plays %s', (old, now) => {
  expect(read({ choice: old }).choice).toBe(now);
});

it('brings a level louder than is allowed now down to the loudest, and leaves a softer one', () => {
  expect(read({ level_dbfs: -30 }).level_dbfs).toBe(-36);
  expect(read({ level_dbfs: -20 }).level_dbfs).toBe(-36);
  expect(read({ level_dbfs: -50 }).level_dbfs).toBe(-50);
  // Never set: the new usual level.
  expect(read({ choice: 'office' }).level_dbfs).toBe(-46);
});

it('reads the old ticked kinds as the beds there are now, each once', () => {
  expect(read({ kinds: ['home', 'coffee_shop', 'traffic', 'music', 'office', 'call_centre'] }).kinds).toEqual([
    'fan',
    'home',
    'office',
    'coffee_shop',
  ]);
  expect(read({ kinds: ['music'] }).kinds).toEqual(['fan']);
});
