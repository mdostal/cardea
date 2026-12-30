import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createPrompter } from '../../src/cli/prompt.js';
import { createRecordingControl, createRecordingSessions } from '../../src/recording/control.js';
import { type CallRecorder, createHostRecording, RecordingNotChosenError } from '../../src/recording/host.js';
import { RECORDING_ANNOUNCEMENT } from '../../src/recording/wording.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { type SettingsDocument, settingsDocument } from '../../src/settings/schema.js';
import { capabilityScope } from '../../src/wizard/apply.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { runWizard } from '../../src/wizard/runner.js';
import { invitationsFrom } from '../../src/wizard/steps/calendar.js';
import { CALENDAR_CAPABILITY, presetOf } from '../../src/wizard/steps/core.js';
import {
  MEETING_RECORD_AUDIO_KEY,
  MEETING_RECORDING_REMINDER,
  MEETING_RECORDING_UNSUPPORTED_NOTE,
  RECORDING_AUDIO_KEY,
  RECORDING_REMINDER,
  recordingFromAnswers,
} from '../../src/wizard/steps/recording.js';
import { applySpy, IDENTITY, scriptedPrompter, testAdapter, testRegistry } from './support.js';

function calendarAndPhoneRegistry() {
  return testRegistry([
    testAdapter('calendar.test', [{ id: 'setup', title: 'Calendar', fields: [] }]),
    testAdapter('channel.phone-twilio', [{ id: 'setup', title: 'Phone', fields: [] }]),
  ]);
}

function fakeRecorder(): { recorder: CallRecorder; started: number } {
  const state = { started: 0 };
  return {
    get started() {
      return state.started;
    },
    recorder: {
      start: async () => {
        state.started += 1;
        return { recordingId: 'RE-test-1' };
      },
      stop: async () => {},
    },
  };
}

describe('D51 wizard recording questions (D4.27, D4.28, D4.29)', () => {
  it('D4.27: pressing Enter at the recording question sets true and the first call says it is recorded', async () => {
    const plan = buildWizardPlan(testRegistry(), presetOf({}), {});
    const step = plan.steps.find((s) => s.id === 'recording');
    expect(step?.help).toBe(RECORDING_REMINDER);
    const wordings = step?.fields.find((f) => f.name === 'recording.wording')?.options ?? [];
    expect(wordings.map(({ about }) => about).join('\n')).toContain(RECORDING_ANNOUNCEMENT);
    expect(step?.help).toContain('stop recording');

    const audioField = step?.fields.find((f) => f.name === RECORDING_AUDIO_KEY);
    expect(audioField).toMatchObject({ kind: 'boolean', required: true, suggested: true });
    expect(audioField).not.toHaveProperty('default');
    if (audioField === undefined) throw new Error('missing recording.audio_default field');

    // Pressing Enter at the terminal selects yes (true).
    const input = new PassThrough();
    const output = new PassThrough();
    const pending = createPrompter({ input, output }).ask(audioField, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write('\r');
    const chosen = await pending;
    expect(chosen).toBe(true);

    const recording = recordingFromAnswers({ [RECORDING_AUDIO_KEY]: chosen });
    expect(recording).toEqual({ audio_default: true, announce: true });

    // The first phone call announces recording and starts the carrier recording.
    const rec = fakeRecorder();
    const sessions = createRecordingSessions();
    const host = createHostRecording({
      receptionist: 'front-desk',
      channelId: 'channel.phone-twilio',
      runtimeAudioRecording: true,
      policy: async () => ({
        audioDefault: recording?.audio_default ?? null,
        announce: recording?.announce ?? true,
        perCallOverride: true,
      }),
      sessions,
      callerStop: createRecordingControl({ sessions, reason: 'caller_request' }),
      recorder: rec.recorder,
    });
    expect(await host.announcement()).toEqual({ announcement: RECORDING_ANNOUNCEMENT });
    const session = await host.begin({ sessionId: 'sess-1', channelSessionRef: 'CA-test-1' });
    expect(session.mode).toBe('audio');
    expect(session.openingLine('Hello.')).toContain(RECORDING_ANNOUNCEMENT);
    await session.finish();

    // When meetings are set up with a joiner that can record, Enter at the meeting recording question sets true.
    const reg = calendarAndPhoneRegistry();
    const meetingPrompter = scriptedPrompter({
      ...IDENTITY,
      // Ticked on the checklist, and yes to meetings, which a phone receptionist defaults to no (PANT-3161).
      'integrations.calendar': true,
      'meetings.join': true,
      'adapters.calendar': 'calendar.test',
      'meetings.select': 'every_event',
      'phone.skip': false,
      'reach.phone': true,
    });
    const spy = applySpy();
    const result = await runWizard({ registry: reg, scripted: false, prompter: meetingPrompter, apply: spy.apply });
    expect(result.ok).toBe(true);
    expect(meetingPrompter.asked).toContain(MEETING_RECORD_AUDIO_KEY);
    expect(meetingPrompter.shown).toContain(MEETING_RECORDING_REMINDER);
    expect(spy.calls[0]?.answers[MEETING_RECORD_AUDIO_KEY]).toBe(true);
    expect(invitationsFrom(spy.calls[0]?.answers ?? {})?.record_audio).toBe(true);
  });

  it('D4.28: an answers file without the key leaves recording not chosen and records nothing', async () => {
    // Without recording.audio_default, scripted setup refuses and creates nothing.
    const spy = applySpy();
    const callResult = await runWizard({
      registry: testRegistry(),
      scripted: true,
      answers: IDENTITY,
      apply: spy.apply,
    });
    expect(callResult.ok).toBe(false);
    expect(callResult.ok ? '' : callResult.reason).toContain('recording.audio_default has no answer');
    expect(spy.calls).toEqual([]);
    expect(recordingFromAnswers(IDENTITY)).toBeUndefined();

    // A receptionist whose recording choice is null refuses calls and records nothing.
    const rec = fakeRecorder();
    const sessions = createRecordingSessions();
    const host = createHostRecording({
      receptionist: 'front-desk',
      channelId: 'channel.phone-twilio',
      runtimeAudioRecording: true,
      policy: async () => ({ audioDefault: null, announce: true, perCallOverride: true }),
      sessions,
      callerStop: createRecordingControl({ sessions, reason: 'caller_request' }),
      recorder: rec.recorder,
    });
    await expect(host.begin({ sessionId: 'sess-2', channelSessionRef: 'CA-test-2' })).rejects.toThrow(
      RecordingNotChosenError,
    );
    expect(rec.started).toBe(0);

    // Without meetings.record_audio when meetings can record, scripted setup refuses and creates nothing.
    const reg = calendarAndPhoneRegistry();
    const meetingSpy = applySpy();
    const meetingAnswers = {
      ...IDENTITY,
      [RECORDING_AUDIO_KEY]: true,
      'adapters.calendar': 'calendar.test',
      'meetings.select': 'every_event',
      'phone.skip': false,
      'reach.phone': true,
    };
    const meetingResult = await runWizard({
      registry: reg,
      scripted: true,
      answers: meetingAnswers,
      apply: meetingSpy.apply,
    });
    expect(meetingResult.ok).toBe(false);
    expect(meetingResult.ok ? '' : meetingResult.reason).toContain('meetings.record_audio has no answer');
    expect(meetingSpy.calls).toEqual([]);
    expect(invitationsFrom(meetingAnswers)?.record_audio).toBeUndefined();
  });

  it('D4.29: a joiner that cannot record skips the meeting recording question and the review says why', async () => {
    const reg = calendarAndPhoneRegistry();

    // 1. Full setup with calendar and no phone channel (cannot record meetings).
    const prompter = scriptedPrompter({
      ...IDENTITY,
      'integrations.calendar': true,
      'adapters.calendar': 'calendar.test',
      'meetings.select': 'every_event',
      'reach.phone': false,
    });
    const spy = applySpy();
    const result = await runWizard({ registry: reg, scripted: false, prompter, apply: spy.apply });
    expect(result.ok).toBe(true);
    expect(prompter.asked).not.toContain(MEETING_RECORD_AUDIO_KEY);
    expect(prompter.shown.join('\n')).toContain(MEETING_RECORDING_UNSUPPORTED_NOTE);

    // 2. Existing receptionist with only a browser joiner (cannot record) reconfiguring calendar.
    const base = defaultSettings('incoming-calls');
    const doc: SettingsDocument = settingsDocument.parse({
      ...base,
      adapters: { ...base.adapters, channel: null },
      meetings: {
        joiners: [{ id: 'channel.meet-browser', settings: { loopback_url: 'http://127.0.0.1:8000' } }],
        order: ['browser'],
      },
    });
    const scoped = capabilityScope(reg, doc, CALENDAR_CAPABILITY);
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;

    const calPrompter = scriptedPrompter({
      'adapters.calendar': 'calendar.test',
      'meetings.select': 'every_event',
    });
    const calSpy = applySpy();
    const calResult = await runWizard({
      registry: reg,
      scope: scoped.scope,
      scripted: false,
      prompter: calPrompter,
      apply: calSpy.apply,
    });
    expect(calResult.ok).toBe(true);
    expect(calPrompter.asked).not.toContain(MEETING_RECORD_AUDIO_KEY);
    expect(calPrompter.shown.join('\n')).toContain(MEETING_RECORDING_UNSUPPORTED_NOTE);
  });
});
