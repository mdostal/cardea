// J3.05 — announces before anyone is heard.
// `begin` runs first and calls no model; the announcement (who it is, and whom it answers
// for) is the opening line; an utterance heard before it has been spoken is not a turn and no model
// is called for it; if `begin` refuses, the joiner leaves and nothing was spoken; and the display
// name ends with `(AI assistant)` whatever the caller supplied.
import { describe, expect, it } from 'vitest';
import { AI_ASSISTANT_SUFFIX, type MeetingJoinTarget } from '../../src/contracts/meeting.js';
import { type ScriptedTextMedia, scriptedJoiner } from '../support/scripted-joiner.js';
import { ANSWERS_FOR, LINK_TARGET, MEETING_ID, meetingRig, NAME, settle } from './rig.js';

describe('meeting runner: announcement and display name (J3.05)', () => {
  it('announces before anyone is heard', async () => {
    const base = scriptedJoiner({ media: 'text' });
    const seenTargets: MeetingJoinTarget[] = [];
    const joiner: typeof base = {
      ...base,
      async join(req) {
        seenTargets.push(req.target);
        const res = await base.join(req);
        if (res.state === 'joined' && res.media.kind === 'text') {
          (res.media as ScriptedTextMedia).holdSpeech = true;
        }
        return res;
      },
    };
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);

    // Even if the caller tries to supply another display name, the runner builds its own.
    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-announce-1' },
      target: { ...LINK_TARGET, displayName: 'Totally Human Caller', asWritten: true },
    });
    await settle();

    // Display name sent to joiner ends with `(AI assistant)` and ignores caller input.
    expect(seenTargets).toHaveLength(1);
    expect(seenTargets[0]?.displayName).toBe(`${NAME} ${AI_ASSISTANT_SUFFIX}`);
    expect(seenTargets[0]?.displayName.endsWith(AI_ASSISTANT_SUFFIX)).toBe(true);
    // Only the operator's own label is shown without the state beside it, whatever the caller says.
    expect(seenTargets[0]?.asWritten).toBeUndefined();

    // `begin` ran first and called no model; opening line spoken is the announcement.
    expect(rig.fake.begins).toHaveLength(1);
    expect(rig.fake.modelCalls()).toBe(0);
    const media = base.media[0] as ScriptedTextMedia;
    expect(media.spoken).toHaveLength(1);
    const opening = media.spoken[0] ?? '';
    expect(opening).toMatch(/Hello, this is /);
    expect(opening).toContain(ANSWERS_FOR);

    // While the announcement is still being spoken, an utterance is dropped and calls no model.
    media.hear('Hello before you finished speaking');
    await settle();
    expect(rig.fake.modelCalls()).toBe(0);

    // Release the announcement; now an utterance becomes a turn and calls the model.
    media.holdSpeech = false;
    media.release();
    await settle();
    media.hear('Now I am speaking after the announcement');
    await settle();
    expect(rig.fake.modelCalls()).toBe(1);

    await run.leave('operator');
  });

  it('leaves without speaking when ConversationHost.begin refuses', async () => {
    const joiner = scriptedJoiner({ media: 'text' });
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);
    rig.fake.refuse();

    const run = rig.runner.start({
      meetingId: MEETING_ID,
      source: { eventUid: 'evt-announce-refuse' },
      target: LINK_TARGET,
    });
    const result = await run.done;

    expect(result.state).toBe('failed');
    expect(rig.fake.begins).toHaveLength(1);
    expect(rig.fake.modelCalls()).toBe(0);
    const media = joiner.media[0] as ScriptedTextMedia;
    expect(media.spoken).toEqual([]);
    expect(joiner.leaveCalls).toHaveLength(1);
    expect(media.closes).toBeGreaterThanOrEqual(1);
  });
});
