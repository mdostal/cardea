import { expect, it } from 'vitest';
import { recordCall } from '../../src/calls/sqlite-store.js';
import { buildUntrustedEnvelope } from '../../src/control/untrusted.js';
import { createSqliteEventStore } from '../../src/events/sqlite-event-store.js';
import { untrustedText } from '../../src/events/types.js';
import { collectCompanion, readCompanion } from '../../src/meetings/companion/record.js';
import { callsShowOperation } from '../../src/operations/ops/calls.js';
import { callWithMessage, context, facts, invoke } from '../calls-store/fixtures.js';
import { BY, PHONE, retentionSettings, rig } from '../data-handling/support.js';
import {
  ANNEX_TOKEN,
  bearer,
  fixture,
  memorySink,
  OTHER_SLUG,
  openStream,
  started,
  streamPath,
  streamServer,
  until,
} from '../events-stream/support.js';

async function scripted() {
  const r = await rig();
  const { bus, streams } = fixture();
  const base = { scopeId: r.slug, meetingId: 'meeting-1', audience: 'operator_only' } as const;
  let recording = true;
  const history = collectCompanion(bus, r.slug, base.meetingId, () => recording);
  const sink = memorySink();
  const open = streams.open({ tokenId: 'outside', scopeId: r.slug, restricted: true }, sink);
  if (!open.ok) throw Error('stream refused');
  await open.stream.ready;
  function note(noteId: string) {
    bus.publishCompanion({
      ...base,
      type: 'companion.note',
      data: { noteId, kind: 'forgot', sources: [{ kind: 'brief', ref: 'b1' }] },
      untrusted: { note: untrustedText(`private ${noteId}`, 'companion_note') },
    });
  }
  note('n1');
  bus.publishCompanion({
    ...base,
    type: 'companion.state',
    data: { step: 'delivery', noteId: 'n1', state: 'delivered' },
  });
  bus.publishCompanion({
    ...base,
    type: 'companion.state',
    data: { step: 'reply', noteId: 'n1', reply: 'read', result: 'applied' },
  });
  for (const state of ['pending', 'approved', 'said'] as const)
    bus.publishCompanion({
      ...base,
      type: 'companion.room_line',
      data: { state, lineId: 'line-1', via: 'voice' },
      untrusted: state === 'approved' ? {} : { line: untrustedText('Public question', 'assistant') },
    });
  note('n2');
  bus.publishCompanion({
    ...base,
    type: 'companion.state',
    data: { step: 'reply', noteId: 'n2', reply: 'stay_quiet', result: 'applied' },
  });
  recording = false;
  note('after-stop');
  history.close();
  open.stream.close();
  expect(sink.text()).not.toContain('companion');
  const made = callWithMessage(1);
  const id = made.callId;
  await recordCall(r.store, {
    ...made,
    contactId: r.contactId(PHONE),
    facts: facts({ meeting: { id: base.meetingId, leaveReason: 'operator', companion: history.events } }),
  });
  const show = async (limited: boolean) => {
    const output = await invoke(
      { ...context(r, ['read', 'read_sensitive']), ...(limited ? { receptionists: [r.slug] } : {}) },
      'calls.show',
      { id, slug: r.slug },
    );
    return buildUntrustedEnvelope(callsShowOperation.output, output);
  };
  return { r, id, show };
}
it('S18.70 keeps both notes and the independent room line in order up to recording stop', async () => {
  const { show } = await scripted();
  const result = await show(false);
  expect(result.data).toMatchObject({
    call: {
      companion: [
        { state: 'written', note_id: 'n1' },
        { state: 'delivered' },
        { reply: 'read' },
        { state: 'pending' },
        { state: 'approved' },
        { state: 'said', via: 'voice' },
        { state: 'written', note_id: 'n2' },
        { reply: 'stay_quiet', note_id: 'n2' },
      ],
    },
  });
  expect(JSON.stringify(result.data)).not.toMatch(/private|Public question/);
  expect(result.untrusted).toMatchObject({
    'call.companion[0].note': { text: 'private n1' },
    'call.companion[5].line': { text: 'Public question' },
    'call.companion[6].note': { text: 'private n2' },
  });
});
it('S18.71 withholds private history from a limited sensitive token and ordinary event replay', async () => {
  const { r, id, show } = await scripted();
  expect(JSON.stringify(await show(true))).not.toMatch(/private|companion|Public question/);
  expect(await createSqliteEventStore(r.store).list(id, -100, 100)).toEqual([]);
});
it.each(['forget', 'expiry'])('S18.72 removes the private events on %s', async (how) => {
  const { r, id } = await scripted();
  expect(await readCompanion(r.store, id)).toHaveLength(8);
  await retentionSettings(r, { transcripts_days: 30 });
  const data = await r.open({ now: new Date('2027-06-01T00:00:00Z') });
  try {
    if (how === 'forget') await data.forget({ phone: PHONE }, BY);
    else await data.retention({ dryRun: false }, BY);
    expect(await readCompanion(r.store, id)).toEqual([]);
  } finally {
    await data.close();
  }
});

it('S18.71 a sensitive bearer limited to this receptionist gets the live conversation only', async () => {
  const f = fixture();
  const { port } = await streamServer(f);
  const reader = await openStream(port, streamPath(OTHER_SLUG), bearer(ANNEX_TOKEN));
  try {
    await until(() => f.streams.count() === 1, 'stream open');
    f.bus.publishCompanion({
      type: 'companion.note',
      scopeId: OTHER_SLUG,
      meetingId: 'meeting-1',
      audience: 'operator_only',
      data: { noteId: 'n1', kind: 'fact', sources: [{ kind: 'brief', ref: 'b1' }] },
      untrusted: { note: untrustedText('private', 'companion_note') },
    });
    f.bus.publish(started('session-1', OTHER_SLUG));
    const [frame] = await reader.waitForFrames(1);
    expect(frame?.event).toBe('session.started');
  } finally {
    reader.close();
  }
});
