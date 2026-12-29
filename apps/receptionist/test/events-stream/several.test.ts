// PANT-3886: one stream carries every receptionist the caller may reach. Twelve on one connection; a caller limited to
// some hears only those, whatever it asks for, and stops hearing one as soon as its reach shrinks; a client that comes
// back gets everything it missed, once; and it is told what is going on now. Invented names only.
import { describe, expect, it } from 'vitest';
import { LIVE_EVENT, parseCursor, STREAM_LIMITS, type StreamPrincipal } from '../../src/control/events-stream/index.js';
import type { NewConversationEvent } from '../../src/events/index.js';
import { OPERATION_SCOPES } from '../../src/operations/scopes.js';
import { CHANNEL } from '../support/record-events.js';
import {
  ANNEX_TOKEN,
  bearer,
  type Fixture,
  FULL_TOKEN,
  fixture,
  heard,
  memorySink,
  openStream,
  type ParsedFrame,
  parseFrames,
  READ_TOKEN,
  type Reader,
  started,
  streamServer,
  until,
} from './support.js';

const ALL = '/api/v1/events/stream?receptionists=all';
const TWELVE = Array.from({ length: 12 }, (_, i) => `desk-${String(i + 1).padStart(2, '0')}`);

const ended = (sessionId: string, scopeId: string): NewConversationEvent => ({
  scopeId,
  sessionId,
  channel: CHANNEL,
  type: 'session.ended',
  data: { outcome: 'ended', endedBy: 'caller_hung_up', durationMs: 1000, turns: 1 },
});
const missedMeeting = (scopeId: string) =>
  ({ scopeId, type: 'meeting.state', meetingId: 'meet-1', data: { state: 'missed' } }) as Parameters<
    Fixture['bus']['publishMeeting']
  >[0];

const body = (frame: ParsedFrame) => JSON.parse(frame.data[0] ?? '{}');
const events = (reader: Reader) => reader.frames().filter((one) => one.id !== undefined);
const lives = (reader: Reader) => reader.frames().filter((one) => one.event === LIVE_EVENT);
const settled = (reader: Reader, times = 1) => until(() => lives(reader).length >= times, 'the live frame');

/** The `Last-Event-ID` a client sends that read these frames. */
function cursorOf(reader: Reader): string {
  const { run, receptionists } = body(lives(reader).at(-1) as ParsedFrame);
  const seqs = new Map<string, number>(
    Object.entries(receptionists as Record<string, { seq: number }>).map(([slug, { seq }]) => [slug, seq]),
  );
  for (const { id } of events(reader)) {
    const [, slug = '', seq] = String(id).split(':');
    seqs.set(slug, Math.max(seqs.get(slug) ?? 0, Number(seq)));
  }
  return `${run}:${[...seqs].map(([slug, seq]) => `${slug}:${seq}`).join(',')}`;
}

async function rig(slugs: readonly string[], opts: Parameters<typeof fixture>[0] = {}, more = {}) {
  const f = fixture(opts);
  const here = { slugs };
  const server = await streamServer(f, undefined, {
    receptionists: async () => here.slugs.map((slug) => ({ slug })),
    ...more,
  });
  const read = (token = FULL_TOKEN, headers = {}) => openStream(server.port, ALL, { ...bearer(token), ...headers });
  return { ...server, f, here, read };
}

describe('PANT-3886 one stream for every receptionist', () => {
  it('carries twelve on one connection, each event with its receptionist, beside a stream of one', async () => {
    const { f, port, read } = await rig(TWELVE);
    f.bus.publish(started('before', 'desk-03'));
    const reader = await read();
    await settled(reader);
    expect(f.streams.count()).toBe(1);
    const one = await openStream(port, '/api/v1/events/stream?slug=desk-12', bearer(FULL_TOKEN));
    for (const slug of TWELVE) f.bus.publish(started(`s-${slug}`, slug));
    f.bus.publishMeeting(missedMeeting('desk-07'));
    await reader.waitForFrames(14);
    const got = events(reader).map((frame) => [frame.id?.split(':').slice(1).join(':'), body(frame).receptionist]);
    expect(got[0]).toEqual(['desk-03:1', 'desk-03']);
    expect(new Set(got.map(([, slug]) => slug))).toEqual(new Set(TWELVE));
    expect(got.at(-1)).toEqual(['desk-07:2', 'desk-07']);
    // It says what was going on when it opened.
    expect(body(lives(reader)[0] as ParsedFrame).receptionists['desk-03']).toEqual({ seq: 1, sessions: ['before'] });
    expect(body(lives(reader)[0] as ParsedFrame).receptionists['desk-04']).toEqual({ seq: 0, sessions: [] });
    // The older form is as it was: a bare number, and no receptionist.
    const [frame] = await one.waitForFrames(1);
    expect(frame?.id).toBe('1');
    expect(body(frame as ParsedFrame)).not.toHaveProperty('receptionist');
  });

  it('gives a limited caller only its own, and nothing by asking', async () => {
    const { app, f, read } = await rig(['studio', 'annex', 'front']);
    f.bus.publish(started('hidden', 'studio'));
    f.bus.publish(started('own', 'annex'));
    const reader = await read(ANNEX_TOKEN);
    await settled(reader);
    f.bus.publish(heard(1, 'a private word', 'hidden', 'studio'));
    f.bus.publishMeeting(missedMeeting('front'));
    f.bus.publish(heard(1, undefined, 'own', 'annex'));
    await reader.waitForFrames(2);
    expect(events(reader).map((frame) => body(frame).receptionist)).toEqual(['annex', 'annex']);
    expect(Object.keys(body(lives(reader)[0] as ParsedFrame).receptionists)).toEqual(['annex']);
    expect(reader.text()).not.toMatch(/studio|front|hidden|private word/);

    // A position for one out of reach is no way in, and nobody is named by hand.
    const run = body(lives(reader)[0] as ParsedFrame).run;
    const again = await read(ANNEX_TOKEN, { 'last-event-id': `${run}:studio:0,annex:0` });
    await settled(again);
    expect(again.text()).not.toMatch(/studio|hidden/);
    for (const url of [`${ALL}&slug=studio`, `${ALL}&session=own`, ALL.replace('all', 'studio,annex')])
      expect((await app.inject({ url, headers: bearer(ANNEX_TOKEN) })).statusCode, url).toBe(400);
    expect((await app.inject({ url: ALL, headers: bearer(READ_TOKEN) })).statusCode).toBe(403);
    expect((await app.inject({ url: ALL })).statusCode).toBe(401);
  });

  it('follows the reach while it is open: one added is heard, one taken away is not', async () => {
    const f = fixture();
    const reach: StreamPrincipal = { tokenId: 'tok', scopes: OPERATION_SCOPES, receptionists: ['annex', 'front'] };
    let list = ['studio', 'annex', 'front'];
    const { port } = await streamServer(f, async () => reach, {
      receptionists: async () => list.map((slug) => ({ slug })),
      recheckMs: 10,
    });
    const reader = await openStream(port, ALL);
    await settled(reader);
    f.bus.publish(started('new-one', 'studio'));
    reach.receptionists = ['annex', 'studio'];
    await settled(reader, 2);
    // Its call had started before it was in reach: it is told of it all the same.
    f.bus.publish(started('late', 'front'));
    f.bus.publish(heard(1, undefined, 'new-one', 'studio'));
    await reader.waitForFrames(2);
    expect(events(reader).map((frame) => [body(frame).receptionist, frame.event])).toEqual([
      ['studio', 'session.started'],
      ['studio', 'turn.heard'],
    ]);
    // Removed from the install.
    list = ['annex'];
    await settled(reader, 3);
    expect(Object.keys(body(lives(reader).at(-1) as ParsedFrame).receptionists)).toEqual(['annex']);
    reach.scopes = ['read'];
    await reader.ended;
    expect(f.listeners()).toBe(0);
  });

  it('a client that comes back gets what it missed, once, also of a call that ended and a meeting', async () => {
    const { f, read } = await rig(['studio', 'annex', 'front']);
    f.bus.publish(started('a', 'studio'));
    f.bus.publish(started('b', 'annex'));
    f.bus.publish(started('old', 'front'));
    f.bus.publish(ended('old', 'front'));
    const first = await read();
    await first.waitForFrames(2);
    await settled(first);
    const cursor = cursorOf(first);
    first.close();
    await until(() => f.streams.count() === 0, 'the first stream to close');

    f.bus.publish(heard(1, 'while away', 'a', 'studio'));
    f.bus.publish(ended('a', 'studio'));
    f.bus.publishMeeting(missedMeeting('annex'));
    f.bus.publish(started('c', 'front'));
    const second = await read(FULL_TOKEN, { 'last-event-id': cursor });
    await settled(second);
    f.bus.publish(heard(1, undefined, 'b', 'annex'));
    await second.waitForFrames(5);
    expect(events(second).map((frame) => [body(frame).receptionist, frame.event])).toEqual([
      ['studio', 'turn.heard'],
      ['studio', 'session.ended'],
      ['annex', 'meeting.state'],
      ['front', 'session.started'],
      ['annex', 'turn.heard'],
    ]);
    const { receptionists } = body(lives(second)[0] as ParsedFrame);
    expect(receptionists.studio).toEqual({ seq: 3, sessions: [] });
    expect(receptionists.front.sessions).toEqual(['c']);
  });

  it('a position of an earlier run of the service does not hide what this one says', async () => {
    const { f, app, read } = await rig(['studio']);
    f.bus.publish(started('now', 'studio'));
    const reader = await read(FULL_TOKEN, { 'last-event-id': '00000000:studio:900' });
    await reader.waitForFrames(1);
    expect(events(reader).map((frame) => frame.event)).toEqual(['session.started']);
    for (const id of ['7', 'studio:7', '00000000:', '00000000:Studio:7', '00000000:studio:7,', 'x'])
      expect((await app.inject({ url: ALL, headers: { ...bearer(FULL_TOKEN), 'last-event-id': id } })).statusCode).toBe(
        400,
      );
    expect(parseCursor(undefined)).toBeUndefined();
  });

  it('counts once for its token and once for each receptionist, and is reset when nobody reads it', async () => {
    const f = fixture();
    for (let i = 0; i < STREAM_LIMITS.perToken; i++)
      expect(f.streams.open({ tokenId: 'one', scopeIds: TWELVE }, memorySink()).ok).toBe(true);
    expect(f.streams.open({ tokenId: 'one', scopeIds: TWELVE }, memorySink()).ok).toBe(false);
    for (let i = STREAM_LIMITS.perToken; i < STREAM_LIMITS.perReceptionist; i++)
      f.streams.open({ tokenId: `t-${i}`, scopeId: 'desk-05' }, memorySink());
    expect(f.streams.open({ tokenId: 'two', scopeIds: TWELVE }, memorySink()).ok).toBe(false);
    expect(f.streams.open({ tokenId: 'two', scopeIds: ['desk-06'] }, memorySink()).ok).toBe(true);

    const slow = memorySink();
    const opened = f.streams.open({ tokenId: 'slow', scopeIds: ['desk-01', 'desk-02'] }, slow);
    if (opened.ok) await opened.stream.ready;
    // Two receptionists may wait for twice the bytes of one, and no more.
    slow.pending = 2 * STREAM_LIMITS.maxPendingBytes;
    f.bus.publish(started('s', 'desk-01'));
    expect(slow.closed).toBe(false);
    slow.pending += 1;
    f.bus.publish(heard(1, undefined, 's', 'desk-01'));
    expect(slow.closed).toBe(true);
    expect(parseFrames(slow.text()).at(-1)?.event).toBe('reset');
  });
});
