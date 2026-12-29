// PANT-4143: a caller who waits for a person, on hold or while a person has the call, is not asked whether they are there.
import { expect, it } from 'vitest';
import { QUIET_CHECK_MS, STILL_THERE } from '../../src/channels/host.js';
import { OPERATOR, takeoverRig } from '../support/takeover-rig.js';

it('a caller on hold hears no check, and one the receptionist talks to does', async () => {
  const rig = takeoverRig();
  const call = await rig.begin();
  await call.say('Is Robin there, please?');
  await rig.service.take(call.sessionId, OPERATOR);
  rig.time.elapse(QUIET_CHECK_MS * 2);
  expect(call.live.quietLine?.()).toBeUndefined();
  expect(call.live.tick()).toBeUndefined();

  await rig.service.release(call.sessionId, OPERATOR);
  await call.say('Hello?');
  rig.time.elapse(QUIET_CHECK_MS + 1);
  expect(call.live.quietLine?.()).toContain(STILL_THERE);
});
