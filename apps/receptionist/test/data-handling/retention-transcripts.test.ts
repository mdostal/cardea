// M5.74: past the period a call keeps its outcome and loses its words; a dry run says the same and
// deletes nothing. Recordings have their own period.
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMeetingCaptureStore } from '../../src/meetings/capture/store.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { recordHeard } from '../../src/outgoing/record.js';
import { BY, call, localRecording, OTHER_PHONE, PHONE, retentionSettings, rig, rows } from './support.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

describe('the retention sweep on calls (M5.74)', () => {
  it('transcripts expire', async () => {
    const r = await rig();
    const old = await call(r, 1, PHONE, { endedAt: daysAgo(40), message: true });
    const recent = await call(r, 2, OTHER_PHONE, { endedAt: daysAgo(10) });
    await retentionSettings(r, { transcripts_days: 30 });
    const kept = await r.store.get(
      'select id, outcome_kind, outcome_json, started_at, ended_at from calls where id = ?',
      [old],
    );

    const data = await r.open({ now: NOW });
    const dry = await data.retention({ dryRun: true }, BY);
    expect(dry).toMatchObject({ dryRun: true, transcripts: { calls: 1, turns: 2, events: 1 } });
    expect(await rows(r, 'call_turns')).toBe(4);
    expect(await rows(r, 'call_events')).toBe(2);
    expect(await r.store.all("select 1 from audit_log where kind = 'retention_swept'")).toEqual([]);

    const run = await data.retention({ dryRun: false }, BY);
    expect({ ...run, dryRun: true }).toEqual(dry);
    expect(
      await r.store.get('select id, outcome_kind, outcome_json, started_at, ended_at from calls where id = ?', [old]),
    ).toEqual(kept);
    expect(await r.store.get('select summary from calls where id = ?', [old])).toEqual({ summary: null });
    expect(await r.store.all('select distinct call_id from call_turns')).toEqual([{ call_id: recent }]);
    expect(await r.store.all('select distinct call_id from call_events')).toEqual([{ call_id: recent }]);
    // A message is for the operator to act on: it is not a transcript.
    expect(await rows(r, 'messages')).toBe(1);
    const [audit] = await r.store.all<{ counts_json: string }>(
      "select counts_json from audit_log where kind = 'retention_swept'",
    );
    expect(JSON.parse(audit?.counts_json ?? '{}')).toMatchObject({ calls: 1, turns: 2, events: 1 });

    expect(await data.retention({ dryRun: false }, BY)).toMatchObject({ transcripts: { calls: 0, turns: 0 } });
    await data.close();
  });

  it('recordings expire on their own period; one the provider keeps stays listed', async () => {
    const r = await rig();
    const local = await call(r, 1, PHONE, { endedAt: daysAgo(40), recordingId: 'RElocal' });
    const held = await call(r, 2, PHONE, { endedAt: daysAgo(40), recordingId: 'REheld' });
    const recent = await call(r, 3, PHONE, { endedAt: daysAgo(10), recordingId: 'REnew' });
    const gone = localRecording(r, 'RElocal.wav');
    const kept = localRecording(r, 'REnew.wav');
    await retentionSettings(r, { recordings_days: 30 });
    const data = await r.open({ now: NOW, erasers: () => undefined });
    expect((await data.retention({ dryRun: true }, BY)).recordings).toEqual({ due: 2, deleted: 0, held: 0 });
    expect(existsSync(gone)).toBe(true);
    const { recordings, transcripts } = await data.retention({ dryRun: false }, BY);
    await data.close();
    expect(recordings).toEqual({ due: 2, deleted: 1, held: 1 });
    expect(transcripts.calls).toBe(0);
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    const ids = await r.store.all<{ id: string; audio_recording_id: string | null }>(
      'select id, audio_recording_id from calls',
    );
    expect(Object.fromEntries(ids.map((row) => [row.id, row.audio_recording_id]))).toEqual({
      [local]: null,
      [held]: 'REheld',
      [recent]: 'REnew',
    });
    expect(await rows(r, 'call_turns')).toBe(6);
  });

  it('the words captured from this computer go with the transcripts (PANT-4250)', async () => {
    const r = await rig();
    const meetings = createMeetingStore(r.store, () => NOW.getTime());
    const times = { startsAt: daysAgo(41), endsAt: daysAgo(40) };
    const { id } = await meetings.putImported({ title: 'Example planning', ...times, platform: 'unknown' });
    const captures = createMeetingCaptureStore(r.store, () => NOW.getTime());
    const capture = await captures.begin({ meetingId: id, tracks: 'mic', source: 'pipewire', audioKept: false });
    const who = { speaker: 'operator' as const };
    await captures.addSegment(capture.id, id, { track: 'mic', who, at: daysAgo(40), text: 'An old note.' });
    await captures.addSegment(capture.id, id, { track: 'mic', who, at: daysAgo(2), text: 'A new note.' });
    await retentionSettings(r, { transcripts_days: 30 });
    const data = await r.open({ now: NOW });
    await data.retention({ dryRun: false }, BY);
    await data.close();
    expect((await captures.captureSegments(capture.id)).map(({ text }) => text)).toEqual(['A new note.']);
  });

  it('the words on record go with the period; that somebody wrote, when and where, stays (PANT-4338)', async () => {
    const r = await rig();
    const line = (ref: string, at: string) =>
      recordHeard(r.store, r.salt, {
        contactId: r.contactId(PHONE),
        channelId: 'channel.slack',
        threadId: 't',
        ref,
        at,
        words: ref,
      });
    await line('old', daysAgo(40));
    await line('recent', daysAgo(10));
    await retentionSettings(r, { transcripts_days: 30 });
    const data = await r.open({ now: NOW });
    await data.retention({ dryRun: false }, BY);
    expect(await r.store.all('select at, words from message_record order by seq')).toEqual([
      { at: daysAgo(40), words: null },
      { at: daysAgo(10), words: 'recent' },
    ]);
    await data.close();
  });
});
