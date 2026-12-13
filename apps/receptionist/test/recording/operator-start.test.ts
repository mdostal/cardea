// UI.56, UI.57: the operator starts the recording of a live call. The caller hears the announcement
// before the carrier is asked to record, every start is an event and an audit row with no content,
// a caller's stop is final for the call, and a path that cannot record audio says so.
import { describe, expect, it } from 'vitest';
import { RECORDING_ANNOUNCEMENT, type RecordingStartRefusal } from '../../src/recording/index.js';
import { fakeRecorder, type RecordingHome, recordingHome, type Wired, wireRecording } from './support.js';

const API = { via: 'api' } as const;
const REF = 'carrier-call-a';

const begin = (wired: Wired, sessionId = 'call-a') =>
  wired.recording.begin({ sessionId, channelSessionRef: `carrier-${sessionId}` });

const refused = (code: RecordingStartRefusal) => expect.objectContaining({ name: 'RecordingStartError', code });

async function phone(audio: 'true' | 'false' = 'false', home?: RecordingHome) {
  const h = home ?? (await recordingHome());
  await h.setAudio(audio);
  const carrier = fakeRecorder();
  const wired = wireRecording(h, 'phone', carrier.recorder);
  return { home: h, carrier, wired };
}

describe('calls.recording.start: the port', () => {
  it('announce, then start', async () => {
    const { home, carrier, wired } = await phone();
    await begin(wired);
    wired.sessions.noteTurn('call-a', 'party', 'A private thing the caller said.');
    const order: string[] = [];
    wired.onAnnounce = () => void order.push(`announced, recorder asked ${carrier.started.length} times`);
    wired.listen((change) => order.push(`${change.from} to ${change.to}, recorder asked ${carrier.started.length}`));

    await wired.operatorStart.start('call-a', API);

    expect(order).toEqual(['announced, recorder asked 0 times', 'transcript_only to recording, recorder asked 1']);
    expect(wired.announced).toEqual([{ sessionId: 'call-a', line: RECORDING_ANNOUNCEMENT }]);
    expect(carrier.started).toEqual([REF]);
    expect(wired.sessions.mode('call-a')).toBe('audio');
    expect(wired.changes).toMatchObject([
      { sessionId: 'call-a', from: 'transcript_only', to: 'recording', reason: 'operator', surface: 'api' },
    ]);
    expect(await home.recordingAudit()).toEqual([
      {
        kind: 'recording_state_changed',
        actor: 'operator',
        session_id: 'call-a',
        from_value: 'transcript_only',
        to_value: 'recording',
        reason: 'operator',
        surface: 'api',
      },
    ]);
    const rows = JSON.stringify(await home.auditRows());
    expect(rows).not.toContain('private thing');
    expect(rows).not.toContain(RECORDING_ANNOUNCEMENT);

    // Already recording: nothing is said or started a second time.
    await expect(wired.operatorStart.start('call-a', API)).rejects.toEqual(refused('already_recording'));
    expect(wired.announced).toHaveLength(1);
    expect(carrier.started).toHaveLength(1);
  });

  it('starts again after the operator stopped, and keeps both recordings and no text from in between', async () => {
    const { carrier, wired } = await phone('true');
    const session = await begin(wired);
    await wired.sessions.startAudio('call-a', wired.recording.audioStarter('call-a') as never);
    wired.sessions.noteTurn('call-a', 'party', 'Before.');
    await wired.operatorStop.stop('call-a', API);
    wired.sessions.noteTurn('call-a', 'party', 'In between.');
    await wired.operatorStart.start('call-a', API);
    wired.sessions.noteTurn('call-a', 'party', 'After.');

    expect(wired.announced).toHaveLength(1);
    expect(wired.changes.map((c) => [c.from, c.to])).toEqual([
      ['recording', 'stopped'],
      ['stopped', 'recording'],
    ]);
    // The model is not told recording stopped once it runs again.
    expect(wired.sessions.takeNotice('call-a')).toBeUndefined();
    await session.finish();
    expect(carrier.stopped).toEqual([
      { call: REF, recordingId: 'RE0001fixture' },
      { call: REF, recordingId: 'RE0002fixture' },
    ]);
    const facts = wired.sessions.facts('call-a');
    expect(facts).toMatchObject({
      recordingMode: 'audio',
      recordingState: 'on',
      audioRecordingId: 'RE0001fixture',
      moreAudioRecordingIds: ['RE0002fixture'],
    });
    expect(facts?.turns.map((turn) => turn.text)).toEqual(['Before.', 'After.']);
  });

  it("a caller's stop is final", async () => {
    for (const operatorFirst of [false, true]) {
      const { home, carrier, wired } = await phone('true');
      const session = await begin(wired);
      const said: string[] = [];
      const handler = session.handler(async function* (turn) {
        said.push(turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''));
        yield { type: 'reply', reply: { sessionId: 'call-a', parts: [{ type: 'text', text: 'Go on.' }] } };
      } as Parameters<typeof session.handler>[0]);
      const say = async (text: string) => {
        const turn = { sessionId: 'call-a', parts: [{ type: 'text', text }] } as unknown as Parameters<
          typeof handler
        >[0];
        for await (const _event of handler(turn, new AbortController().signal));
      };
      await say('Hello.');
      if (operatorFirst) await wired.operatorStop.stop('call-a', API);
      await say('Please stop recording.');
      const asked = carrier.started.length;
      const audited = (await home.recordingAudit()).length;

      await expect(wired.operatorStart.start('call-a', API)).rejects.toEqual(refused('stopped_by_caller'));
      expect(said).toHaveLength(2);
      expect(wired.announced).toEqual([]);
      expect(carrier.started).toHaveLength(asked);
      expect(wired.sessions.state('call-a')).toBe('stopped');
      expect(await home.recordingAudit()).toHaveLength(audited);
    }
  });

  it('a stop while the recording is being started wins', async () => {
    for (const by of ['caller', 'operator', 'hang-up'] as const) {
      const { carrier, wired } = await phone();
      const session = await begin(wired);
      const starting = carrier.recorder.start;
      carrier.recorder.start = async (call) => {
        if (by === 'caller') await wired.sessions.stop('call-a', 'caller_request');
        else if (by === 'operator') await wired.operatorStop.stop('call-a', API);
        else await session.finish();
        return starting(call);
      };
      const code = { caller: 'stopped_by_caller', operator: 'stopped', 'hang-up': 'not_live' } as const;
      await expect(wired.operatorStart.start('call-a', API)).rejects.toEqual(refused(code[by]));
      expect(carrier.stopped).toEqual([{ call: REF, recordingId: 'RE0001fixture' }]);
      expect(wired.changes.some((change) => change.to === 'recording')).toBe(false);
    }
  });

  it('no audio on this runtime', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const carrier = fakeRecorder();
    // The phone channel on a runtime without audio recording, then the local page.
    for (const wired of [
      wireRecording(home, 'phone', carrier.recorder, false),
      wireRecording(home, 'livekit', carrier.recorder),
      wireRecording(home, 'phone'),
    ]) {
      await begin(wired);
      await expect(wired.operatorStart.start('call-a', API)).rejects.toEqual(refused('unsupported_by_runtime'));
      expect(wired.announced).toEqual([]);
      expect(wired.changes).toEqual([]);
    }
    expect(carrier.started).toEqual([]);
    expect(await home.recordingAudit()).toEqual([]);
  });

  it('says so when the carrier does not record, and can be asked again', async () => {
    const home = await recordingHome();
    await home.setAudio('false');
    const behaviour = { failStart: true };
    const carrier = fakeRecorder(behaviour);
    const wired = wireRecording(home, 'phone', carrier.recorder);
    await begin(wired);
    await expect(wired.operatorStart.start('call-a', API)).rejects.toEqual(refused('carrier_failed'));
    expect(wired.sessions.mode('call-a')).toBe('transcript_only');
    expect(wired.changes).toEqual([]);
    expect(wired.warnings).toEqual(['the carrier recording could not be started for the operator']);
    behaviour.failStart = false;
    await wired.operatorStart.start('call-a', API);
    expect(wired.sessions.mode('call-a')).toBe('audio');
  });

  it('refuses a call that is not live', async () => {
    const { carrier, wired } = await phone();
    const session = await begin(wired);
    await session.finish();
    for (const id of ['call-a', 'no-such-call']) {
      await expect(wired.operatorStart.start(id, API)).rejects.toEqual(refused('not_live'));
    }
    expect(carrier.started).toEqual([]);
  });
});
