import { describe, expect, it } from 'vitest';
import { ActionSchema } from '../../src/index.js';

describe('ActionSchema', () => {
  it('forward carries an id and never a number', () => {
    const accepted = [
      { type: 'forward', targetId: 'front-desk' },
      { type: 'end', reason: 'caller_request' },
      {
        type: 'take_message',
        message: { callerName: 'Alex Example', callbackNumber: '+15555550100', reason: 'A quote' },
      },
    ];
    for (const action of accepted) expect(ActionSchema.safeParse(action).success).toBe(true);

    const rejected = [
      { type: 'forward', targetId: 'front-desk', phone: '+15555550100' },
      { type: 'forward', targetId: 'front-desk', number: '+15555550100' },
      { type: 'forward', phone: '+15555550100' },
      { type: 'dial', targetId: 'front-desk' },
      { type: 'start_recording' },
      { type: 'forward', targetId: 'Front-Desk' },
      { type: 'forward', targetId: '+15555550100' },
      { type: 'forward', targetId: '' },
      { type: 'forward', targetId: 'a'.repeat(33) },
      { type: 'take_message', message: {}, number: '+15555550100' },
      { type: 'take_message', message: { phone: '+15555550100' } },
      { type: 'end', reason: 'bored' },
    ];
    for (const action of rejected) expect(ActionSchema.safeParse(action).success, JSON.stringify(action)).toBe(false);
  });
});
