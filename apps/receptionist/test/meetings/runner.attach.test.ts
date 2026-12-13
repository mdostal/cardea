// J3.128 — a joiner with its own runtime.
// Given a joiner whose media takes the conversation through `attach`, When the runner has begun
// the conversation, Then it is handed over once, the runner starts no second loop for it, and a
// media that is never given a conversation (begin refused) is closed.
import { describe, expect, it } from 'vitest';
import { type ScriptedRuntimeMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { DIAL_TARGET, MEETING_ID, meetingRig, settle } from './rig.js';

describe('meeting runner: runtime media attach (J3.128)', () => {
  it('a joiner with its own runtime', async () => {
    const joiner = scriptedJoiner({ media: 'runtime' });
    const rig = meetingRig([{ id: 'channel.meet-dial', joiner }]);

    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-attach-1' },
      target: DIAL_TARGET,
    });
    await settle();

    // Conversation was begun and handed over once to `media.attach`.
    expect(rig.fake.begins).toHaveLength(1);
    const media = joiner.media[0] as ScriptedRuntimeMedia;
    expect(media.attached).toHaveLength(1);
    // No text session loop was started for a runtime media.
    expect(run.textSession()).toBeUndefined();

    const result = await run.leave('operator');
    expect(result).toEqual({ state: 'ended', reason: 'operator', joinerId: 'channel.meet-dial' });
    expect(media.attached).toHaveLength(1);
    expect(media.closes).toBeGreaterThanOrEqual(1);
  });

  it('closes a runtime media when ConversationHost.begin refuses', async () => {
    const joiner = scriptedJoiner({ media: 'runtime' });
    const rig = meetingRig([{ id: 'channel.meet-dial', joiner }]);
    rig.fake.refuse();

    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-attach-refuse' },
      target: DIAL_TARGET,
    });
    const result = await run.done;

    expect(result.state).toBe('failed');
    const media = joiner.media[0] as ScriptedRuntimeMedia;
    expect(media.attached).toHaveLength(0);
    expect(media.closes).toBeGreaterThanOrEqual(1);
    expect(joiner.leaveCalls).toHaveLength(1);
  });
});
