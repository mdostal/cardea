import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/api/events';
import { liveSessions, reduceEvents, selectSession } from '../../src/live/reduce';
import { asSession, NO_FIT_MESSAGE } from '../support/recorded';

const call = NO_FIT_MESSAGE.filter((event) => event.type !== 'session.ended');
const [start] = call;
if (start === undefined) throw new Error('The recorded call has no events');
const heard = call.filter((event) => event.type === 'turn.heard').slice(0, 1);
const note: StreamEvent = {
  ...start,
  type: 'channel.note',
  data: { note: 'observed', why: 'observe_only' },
  untrusted: {},
};
const mail = asSession([start, ...heard, { ...note, seq: 50 }], 'mail', 100, 60_000);

describe('a mail that is only read (PANT-4634)', () => {
  it('is no live call and never takes the place of one', () => {
    const state = reduceEvents([...call, ...mail]);
    expect(liveSessions(state).map((view) => view.session.id)).toEqual([start.sessionId]);
    expect(selectSession(state, 'mail')?.session.id).toBe(start.sessionId);
  });

  it('is one while a next message in it is being answered', () => {
    const next = asSession(heard, 'mail', 200, 120_000);
    expect(liveSessions(reduceEvents([...mail, ...next])).map((view) => view.session.id)).toEqual(['mail']);
  });

  it('is not shown as the latest call either', () => {
    expect(selectSession(reduceEvents(mail), null)).toBeNull();
  });
});
