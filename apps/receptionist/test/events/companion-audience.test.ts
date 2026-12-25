// S18.14 (s18-notice, PANT-3348, D38, D46): a `companion.note` is the operator's. It never reaches a guest
// channel (the session-scoped bus listener, the live journal, a session-scoped stream) or a token without
// `read_sensitive`; a receptionist-wide stream on a full token carries it. Placeholder data only.
import { describe, expect, it } from 'vitest';
import { untrustedText } from '../../src/events/types.js';
import { noticeEvents } from '../../src/meetings/companion/notice.js';
import {
  bearer,
  FULL_TOKEN,
  fixture,
  memorySink,
  openStream,
  READ_TOKEN,
  SESSION,
  SLUG,
  started,
  streamPath,
  streamServer,
  until,
} from '../events-stream/support.js';

const CANARY = 'canary-contract-ends-march-0001';

const note = {
  scopeId: SLUG,
  meetingId: 'mtg-0001',
  audience: 'operator_only' as const,
  type: 'companion.note' as const,
  data: { noteId: 'n1', kind: 'forgot' as const, sources: [{ kind: 'brief' as const, ref: 'b1' }] },
  untrusted: { note: untrustedText(CANARY, 'companion_note') },
};

describe('S18.14: companion.note is absent wherever a guest can read the stream', () => {
  it('reaches only the operator listener on the bus, never a guest one or the journal', () => {
    const f = fixture();
    f.bus.publish(started());
    const guestSeen: unknown[] = [];
    const operatorSeen: unknown[] = [];
    f.bus.subscribe({ scopeId: SLUG, sessionId: SESSION }, (e) => guestSeen.push(e));
    f.bus.subscribe({ scopeId: SLUG }, (e) => guestSeen.push(e));
    f.bus.subscribeAll((e) => guestSeen.push(e));
    f.bus.subscribeMeetings({ scopeId: SLUG }, (e) => guestSeen.push(e));
    f.bus.subscribeChat({ scopeId: SLUG }, (e) => guestSeen.push(e));
    f.bus.subscribeValue({ scopeId: SLUG }, (e) => guestSeen.push(e));
    f.bus.subscribeCompanion({ scopeId: SLUG }, (e) => operatorSeen.push(e));
    const hooks = noticeEvents(f.bus, SLUG, 'mtg-0001');
    f.bus.publishCompanion(note);
    hooks.onStop('spend_limit', 1, 25);
    expect(guestSeen).toEqual([]);
    expect(operatorSeen).toHaveLength(2);
    expect(operatorSeen[0]).toMatchObject({ type: 'companion.note', audience: 'operator_only' });
    expect(JSON.stringify(f.journal.since(SLUG, SESSION, 0))).not.toContain(CANARY);
    expect(JSON.stringify(f.journal.since(SLUG, SESSION, 0))).not.toContain('companion');
  });

  it('a session-scoped stream (a guest channel) never carries it; the receptionist-wide one does', async () => {
    const f = fixture();
    f.bus.publish(started());
    const guest = memorySink();
    const operator = memorySink();
    const g = f.streams.open({ tokenId: 'tok-guest', scopeId: SLUG, sessionId: SESSION }, guest);
    const o = f.streams.open({ tokenId: 'tok-full', scopeId: SLUG }, operator);
    if (!g.ok || !o.ok) throw new Error('streams did not open');
    // One published while the replay is read is held, then sent: the held path carries it unchanged.
    f.bus.publishCompanion(note);
    await Promise.all([g.stream.ready, o.stream.ready]);
    f.bus.publishCompanion({ ...note, data: { ...note.data, noteId: 'n2' } });
    expect(guest.text()).not.toContain('companion');
    expect(guest.text()).not.toContain(CANARY);
    const frames = operator
      .text()
      .split('\n\n')
      .filter((b) => b.includes('event: companion.note'));
    expect(frames).toHaveLength(2);
    expect(frames[0]).toContain(CANARY);
    expect(frames[0]).toContain('"source":"companion_note"');
    g.stream.close();
    o.stream.close();
  });

  it('a guest-scoped token (no read_sensitive) gets no stream and no note', async () => {
    const f = fixture();
    const { app, port } = await streamServer(f);
    for (const url of [streamPath(), streamPath(SLUG, SESSION)]) {
      const res = await app.inject({ method: 'GET', url, headers: bearer(READ_TOKEN) });
      expect(res.statusCode, url).toBe(403);
      expect(res.body).not.toContain(CANARY);
    }
    // The full token's receptionist-wide stream gets it, as text under `untrusted`.
    const reader = await openStream(port, streamPath(), bearer(FULL_TOKEN));
    await until(() => f.streams.count() === 1, 'the stream is open');
    f.bus.publishCompanion(note);
    const [frame] = await reader.waitForFrames(1);
    expect(frame?.event).toBe('companion.note');
    const payload = JSON.parse(frame?.data[0] ?? '{}');
    expect(payload.untrusted.note.text).toBe(CANARY);
    expect(JSON.stringify(payload.data)).not.toContain(CANARY);
    reader.close();
  });
});
