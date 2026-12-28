// C4.15 (c4-channel-message-contract): text is transcript only. A receptionist whose recording question
// is unanswered takes no text session; one that records by default keeps a transcript and never starts
// an audio recorder.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_LINES } from '../../../src/channels/text/index.js';
import { RECORDING_PATH_STATEMENTS } from '../../../src/recording/paths.js';
import { type TextRig, textRig } from './rig.js';

const rigs: TextRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.close();
});

describe('C4.15 recording on text', () => {
  it('text is transcript only', async () => {
    // The recording question is unanswered: one fixed line, no session, no model call.
    const unanswered = await textRig({ audioDefault: null });
    rigs.push(unanswered);
    await unanswered.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello, is anyone there?' });
    await unanswered.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello again.' });
    expect(unanswered.texts()).toEqual([TEXT_LINES.unavailable]);
    expect(unanswered.ofType('session.started')).toEqual([]);
    expect(unanswered.model.requests).toEqual([]);
    expect(await unanswered.calls()).toEqual([]);

    // The receptionist records by default: the text session keeps a transcript, never audio.
    const recording = await textRig({ audioDefault: true });
    rigs.push(recording);
    await recording.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Hello, I would like to leave a message.' });
    expect(recording.model.requests).toHaveLength(1);
    await recording.close();
    rigs.splice(rigs.indexOf(recording), 1);
    await recording.settle();
    const [call] = await recording.calls();
    expect(call).toMatchObject({ recording_mode: 'transcript_only' });
    expect(recording.recorderStarts).toEqual([]);
    const shown = await recording.call('calls.show', { slug: recording.slug, id: call?.id });
    expect(shown.call.audio_recording_id).toBeNull();
    expect(shown.call.more_audio_recording_ids).toEqual([]);
    expect(RECORDING_PATH_STATEMENTS.text).toMatch(/transcript only/);
  });
});
