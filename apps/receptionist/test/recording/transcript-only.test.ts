// S1.117: outside the carrier path nothing records audio. The terminal and the browser voice
// (LiveKit) paths keep a transcript only, the call record says so, and after a stop no further
// turn text is stored: not in the call's turns and not in its events.

import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { LIVEKIT_CAPABILITIES } from '../../src/adapters/voice-runtime/livekit/runtime.js';
import { createCallRecordsAccess } from '../../src/calls/sqlite-store.js';
import { createConversationHost, NOT_KEPT_NOTE } from '../../src/channels/host.js';
import { createEventBus } from '../../src/events/bus.js';
import { composeEvents } from '../../src/events/compose.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import {
  AUDIO_CAPABLE_CHANNELS,
  callRecordingOf,
  RECORDING_ANNOUNCEMENT,
  RECORDING_PATH_STATEMENTS,
  RECORDING_PATHS_TEXT,
} from '../../src/recording/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { RECORDING_REMINDER } from '../../src/wizard/steps/recording.js';
import { facts } from '../calls-store/fixtures.js';
import { baseConfig } from '../screening/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { fakeClock, partyTurn, runTurn } from '../support/record-events.js';
import { fakeRecorder, type PathName, type RecordingHome, recordingHome, wireRecording } from './support.js';

const say = (text: string) => ({ say: text, action: null });
const CHANNELS: Record<Exclude<PathName, 'phone'>, string> = { console: 'channel.console', livekit: 'channel.local' };

/** One call on a transcript-only path, written with its events to the receptionist's file at call end. */
async function runCall(
  home: RecordingHome,
  path: Exclude<PathName, 'phone'>,
  lines: readonly string[],
  replies?: Parameters<typeof recordingModel>[0],
) {
  const carrier = fakeRecorder();
  // A recorder is wired on purpose: the path, not a missing recorder, is what keeps audio off.
  const wired = wireRecording(home, path, carrier.recorder);
  const clock = fakeClock();
  const bus = createEventBus({ clock });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock });
  wired.listen((change) => {
    const ref = bus.session(change.sessionId);
    if (ref) {
      bus.publish({
        ...ref,
        type: 'recording.state',
        data: { from: change.from, to: change.to, reason: change.reason },
      });
    }
  });
  const config = baseConfig();
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock, secrets: () => [] });
  const model = recordingModel(
    replies ?? [
      say('Thank you. What is the call about?'),
      say('Of course, nothing more is kept. What is the call about?'),
      say('Thank you, I will pass that on.'),
    ],
  );
  const composed = composeEvents({
    bus,
    meta: { scopeId: home.store.receptionistId, channel: { id: CHANNELS[path], kind: 'live' }, clock },
    record: {
      store: home.store,
      journal,
      facts: (sessionId) => ({ ...facts({ channelId: CHANNELS[path] }), ...wired.sessions.facts(sessionId) }),
      now: () => new Date(clock.now()).toISOString(),
    },
    host: ({ outcomeSink }) =>
      createConversationHost({
        loadConfig: async () => config,
        llm: async () => model,
        clock,
        newId: () => `${path}-0001`,
        outcomeSink: outcomeSink ?? { async record() {} },
        guardFactory: safety.guardFactory,
        monitorFactory: safety.monitorFactory,
        limits: firstNumberLimits,
        recording: wired.recording,
      }),
  });
  const conversation = await composed.host.begin({
    channelSessionRef: `${path}-session-1`,
    contact: { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' },
    ...(replies === undefined ? {} : { callingFrom: '+14155550123' }),
  });
  for (const line of lines) {
    clock.advance(1500);
    await runTurn(conversation.handler, partyTurn(conversation.sessionId, line));
  }
  await conversation.finish({ by: 'caller_hung_up' });
  const records = createCallRecordsAccess(home.store);
  const stored = await records.getCall(conversation.sessionId);
  const events = (await records.listEvents(conversation.sessionId, 0, 500)) ?? [];
  const [message] = await records.listMessages({ unreadOnly: false, limit: 1 });
  return { wired, carrier, stored, message, events, model, greeting: config.greeting };
}

describe('S1.117 transcript-only paths', () => {
  it('transcript only paths are stated and stoppable', async () => {
    // Stated plainly, in one place, and shown by the wizard's recording step.
    expect(RECORDING_PATH_STATEMENTS).toEqual({
      phone: 'Phone: the sound can be recorded, by your phone company.',
      browser_voice: 'Voice in the browser: written transcript only.',
      terminal: 'Typing at the terminal: written transcript only.',
      text: 'Text messages: written transcript only.',
      meeting: 'Meetings: written transcript only, unless you turn on recording for meetings. The Meetings page asks.',
    });
    for (const line of Object.values(RECORDING_PATH_STATEMENTS)) {
      expect(RECORDING_PATHS_TEXT).toContain(line);
      expect(RECORDING_REMINDER).toContain(line);
    }
    // Only the carrier path can record audio; the browser voice runtime says it cannot.
    expect(AUDIO_CAPABLE_CHANNELS).toEqual(['channel.phone-twilio', 'channel.phone-plivo']);
    const speech = 'voice_runtime.carrier_speech';
    expect(callRecordingOf('channel.phone-twilio', speech)).toEqual({ possible: 'yes', kept: 'phone_company' });
    expect(callRecordingOf('channel.phone-plivo', speech)).toEqual({ possible: 'yes', kept: 'this_computer' });
    expect(callRecordingOf('channel.phone-plivo', 'voice_runtime.gemini-live').possible).toBe('not_this_way');
    expect(callRecordingOf('channel.phone-telnyx', speech).possible).toBe('not_this_company');
    expect(callRecordingOf(null, speech).possible).toBe('no_phone');
    expect(LIVEKIT_CAPABILITIES.audioRecording).toBe(false);

    const home = await recordingHome();
    // The default says "record audio": on these paths it still means a transcript only.
    await home.setAudio('true');

    for (const path of ['console', 'livekit'] as const) {
      // A call that is never stopped: the whole transcript, no audio, and the record says which.
      const whole = wireRecording(home, path, fakeRecorder().recorder);
      expect(await whole.recording.mode()).toBe('transcript_only');
      expect(await whole.recording.announcement()).toBeUndefined();
      const session = await whole.recording.begin({ sessionId: `${path}-probe`, channelSessionRef: `${path}-probe` });
      expect(session.mode).toBe('transcript_only');
      expect(session.openingLine('Hello.')).toBe('Hello.');
      await session.finish();

      const run = await runCall(home, path, [
        'Hello, my name is Riley Sample.',
        'Please stop recording.',
        'It is about a private book design project.',
      ]);
      // No audio was ever requested, and nothing was announced as an audio recording.
      expect(run.carrier.started).toEqual([]);
      expect(run.carrier.stopped).toEqual([]);
      expect(JSON.stringify(run.events)).not.toContain(RECORDING_ANNOUNCEMENT);

      // The call record says transcript only, and that it was stopped.
      expect(run.stored?.call).toMatchObject({
        recordingMode: 'transcript_only',
        recordingState: 'stopped',
        audioRecordingId: null,
      });
      // The transcript ends with the turn that asked; nothing said after it was stored.
      const texts = (run.stored?.turns ?? []).map((turn) => turn.text);
      expect(texts).toEqual([
        run.greeting,
        'Hello, my name is Riley Sample.',
        'Thank you. What is the call about?',
        'Please stop recording.',
      ]);
      const everything = JSON.stringify([run.stored, run.events]);
      expect(everything).not.toContain('book design');
      // The message they left all the same has only what came before, and says that more is missing (PANT-4295).
      expect(run.stored?.call.outcome.kind).toBe('message_taken');
      expect(everything).toContain('Hello, my name is Riley Sample. Please stop recording.');
      expect(everything).toContain(NOT_KEPT_NOTE);
      expect(everything).not.toContain('nothing more is kept');
      expect(everything).not.toContain('pass that on');
      // The events kept: the stop itself, and after it none that carries text but the message, checked above.
      const stop = run.events.findIndex((event) => event.type === 'recording.state');
      expect(stop).toBeGreaterThan(-1);
      expect(run.events[stop]?.data).toEqual({ from: 'recording', to: 'stopped', reason: 'caller_request' });
      for (const event of run.events.slice(stop + 1).filter((one) => one.type !== 'message.taken'))
        expect(event.untrusted, event.type).toBeUndefined();
      expect(run.events.at(-1)?.type).toBe('session.ended');
      // The model was still told, once, and the stop left one audit row.
      expect(run.wired.callerStops).toHaveLength(1);
      expect(await home.recordingAudit()).toHaveLength(path === 'console' ? 1 : 2);
    }
  });

  it('a transcript-only call that is not stopped keeps its whole transcript', async () => {
    const home = await recordingHome();
    await home.setAudio('false');
    const run = await runCall(home, 'console', [
      'Hello, my name is Riley Sample.',
      'It is about a book design project.',
    ]);
    expect(run.stored?.call).toMatchObject({ recordingMode: 'transcript_only', recordingState: 'on' });
    expect(run.stored?.turns).toHaveLength(5);
    expect(run.events.some((event) => event.type === 'recording.state')).toBe(false);
    expect(await home.recordingAudit()).toEqual([]);
  });

  it('after a stop, neither a reason nor a number given later is kept, only the number of the line (PANT-4295)', async () => {
    const home = await recordingHome();
    await home.setAudio('false');
    const facts = { name: 'Riley Sample', company: 'Example Publishing' };
    const run = await runCall(
      home,
      'console',
      [
        'Riley Sample from Example Publishing.',
        'Please stop recording.',
        'It is about the divorce papers. Call me on 202 555 0147.',
      ],
      [
        { say: 'What is it about?', action: null, facts },
        { say: 'Of course. What is it about?', action: null },
        {
          say: 'I will pass it on.',
          action: {
            type: 'take_message',
            message: { callerName: 'Riley Sample', reason: 'the divorce papers', callbackNumber: '202 555 0147' },
          },
          facts: { ...facts, reason: 'the divorce papers' },
        },
      ],
    );
    const all = JSON.stringify([run.stored, run.events]);
    expect(all).toContain('Riley Sample from Example Publishing.');
    expect(all).toContain(NOT_KEPT_NOTE);
    expect(all).not.toContain('divorce');
    expect(all).not.toContain('555 0147');
    expect(run.message).toMatchObject({ callerName: 'Riley Sample', callbackNumber: '+14155550123' });
  });
});
