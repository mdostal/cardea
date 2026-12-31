// A mail that is only read opens a session, but nobody is on it: it is no live call (PANT-4634).
import { expect, it, onTestFinished } from 'vitest';
import { liveSetup } from '../events-store/support.js';

function live() {
  const { bus, journal, calls } = liveSetup();
  onTestFinished(() => {
    calls.close();
    journal.close();
  });
  const session = (sessionId: string, channel: { id: string; kind: 'message' | 'live' }) => {
    const base = { scopeId: 'desk', sessionId, channel };
    return {
      start: () =>
        bus.publish({
          ...base,
          type: 'session.started',
          data: { contactId: 'c1', assurance: 'claimed', mode: 'message_only', controls: ['say', 'end'] },
        }),
      observe: () => bus.publish({ ...base, type: 'channel.note', data: { note: 'observed', why: 'observe_only' } }),
      hear: () =>
        bus.publish({
          ...base,
          type: 'turn.heard',
          data: { turn: 2, modality: 'text' },
          untrusted: { text: { source: 'party', text: 'Hello', truncated: false } },
        }),
      answer: () =>
        bus.publish({
          ...base,
          type: 'reply.spoken',
          data: { turn: 1, by: 'model' },
          untrusted: { text: { source: 'assistant', text: 'Hello', truncated: false } },
        }),
    };
  };
  const ids = (which: 'list' | 'all') =>
    calls
      .access('desk')
      [which]()
      .map((one) => one.sessionId);
  return { session, ids };
}

it('leaves out what is only read, and keeps the phone', () => {
  const { session, ids } = live();
  const mail = session('mail', { id: 'channel.gmail', kind: 'message' });
  mail.start();
  mail.observe();
  session('phone', { id: 'channel.phone', kind: 'live' }).start();
  expect(ids('list')).toEqual(['phone']);
  // Who removes a receptionist still has to close it.
  expect(ids('all')).toEqual(['mail', 'phone']);
});

it('counts it again once something is answered in it', () => {
  const { session, ids } = live();
  const mail = session('mail', { id: 'channel.gmail', kind: 'message' });
  mail.start();
  mail.observe();
  mail.answer();
  expect(ids('list')).toEqual(['mail']);
});

it('counts it while a next message in it is being answered', () => {
  const { session, ids } = live();
  const mail = session('mail', { id: 'channel.gmail', kind: 'message' });
  mail.start();
  mail.observe();
  mail.hear();
  expect(ids('list')).toEqual(['mail']);
  mail.observe();
  expect(ids('list')).toEqual([]);
});
