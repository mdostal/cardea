// S1.116: whenever audio is recorded the caller is told first. The announcement is part of the
// greeting the carrier speaks, it cannot be talked over, and no setting can drop it: `announce`
// false with audio on is refused by the settings, and ignored here if it ever arrived.
import { describe, expect, it } from 'vitest';
import { connectRelay } from '../../src/adapters/channel/phone-twilio/twiml.js';
import {
  announcedGreeting,
  createHostRecording,
  createRecordingControl,
  createRecordingSessions,
  RECORDING_ANNOUNCEMENT,
} from '../../src/recording/index.js';
import { detectStopRequest } from '../../src/recording/stop-detector.js';
import { CLI } from '../settings/helpers.js';
import { findAll, parseTwiml } from '../support/fake-carrier.js';
import { fakeRecorder, recordingHome, recordingPhoneRig, STUDIO, wireRecording } from './support.js';

describe('S1.116 the recording announcement', () => {
  it('announcement is always spoken with audio', async () => {
    const home = await recordingHome();
    await home.setAudio('true');
    const wired = wireRecording(home, 'phone', fakeRecorder().recorder);
    const rig = recordingPhoneRig(wired);

    // The greeting the carrier speaks carries the notice first, and the caller cannot talk over it.
    const call = await rig.carrier.call();
    const relay = call.relayNode;
    expect(relay?.attrs.welcomeGreeting).toBe(`${RECORDING_ANNOUNCEMENT} ${rig.config.greeting}`);
    expect(relay?.attrs.welcomeGreeting?.startsWith(RECORDING_ANNOUNCEMENT)).toBe(true);
    expect(relay?.attrs.welcomeGreetingInterruptible).toBe('none');
    // The notice names a phrase the stop detector knows.
    expect(RECORDING_ANNOUNCEMENT).toContain('"stop recording"');
    expect(detectStopRequest('stop recording')).toBe(true);
    await call.hangUp();

    // A channel whose greeting is off still speaks the notice: it is never dropped with the greeting.
    expect(announcedGreeting('audio', undefined)).toBe(RECORDING_ANNOUNCEMENT);
    expect(announcedGreeting('audio', '  ')).toBe(RECORDING_ANNOUNCEMENT);
    const silent = parseTwiml(
      connectRelay({
        relayUrl: 'wss://cardea.example.com/ws/route/relay',
        actionUrl: 'https://cardea.example.com/hooks/route/action',
        recordingAnnouncement: RECORDING_ANNOUNCEMENT,
        interruptible: true,
        parameters: { mode: 'screen' },
      }),
    );
    const [node] = findAll(silent, 'ConversationRelay');
    expect(node?.attrs.welcomeGreeting).toBe(RECORDING_ANNOUNCEMENT);
    expect(node?.attrs.welcomeGreetingInterruptible).toBe('none');

    // A runtime that speaks the host's opening line gets the notice in it.
    const session = await wired.recording.begin({ sessionId: 's-1', channelSessionRef: 'call-9' });
    expect(session.mode).toBe('audio');
    expect(session.openingLine('Hello, this is Example Studio.')).toBe(
      `${RECORDING_ANNOUNCEMENT} Hello, this is Example Studio.`,
    );

    // `announce: false` with audio on is impossible by the foundation rule...
    const refused = await home.h.service.setSetting(
      home.h.home,
      { slug: STUDIO, key: 'recording.announce', value: 'false' },
      CLI,
    );
    expect(refused.ok).toBe(false);
    // ...and a policy that said so anyway would still be announced: the notice follows the audio, not the flag.
    const sessions = createRecordingSessions();
    const forced = createHostRecording({
      receptionist: STUDIO,
      policy: async () => ({ audioDefault: true, announce: false, perCallOverride: true }),
      channelId: 'channel.phone-twilio',
      runtimeAudioRecording: true,
      sessions,
      callerStop: createRecordingControl({ sessions, reason: 'caller_request' }),
      recorder: fakeRecorder().recorder,
    });
    expect(await forced.announcement()).toEqual({ announcement: RECORDING_ANNOUNCEMENT });

    // Audio off: nothing is announced, and the greeting stays as the operator wrote it.
    await home.setAudio('false');
    const plain = await recordingPhoneRig(wireRecording(home, 'phone', fakeRecorder().recorder)).carrier.call();
    expect(plain.relayNode?.attrs.welcomeGreeting).toBe(rig.config.greeting);
    expect(plain.relayNode?.attrs.welcomeGreetingInterruptible).toBeUndefined();
    expect(announcedGreeting('transcript_only', 'Hello.')).toBe('Hello.');
  });
});
