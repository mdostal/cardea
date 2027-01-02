// J3.07 — state events are not calls.
// Given a run whose target carries a marker in its link and its digits, When the run joins, waits,
// starts and leaves, Then each step publishes one `meeting.state` event under the meeting id, its
// `data` passes the strict schema, the live journal and the live list hold no entry made by it, and
// the marker appears in no event and no log line.
import { describe, expect, it } from 'vitest';
import { createLiveJournal } from '../../src/events/journal.js';
import { createLiveCalls } from '../../src/events/live-calls.js';
import { MEETING_STATE_SCHEMAS } from '../../src/events/types.js';
import { scriptedJoiner } from '../support/scripted-joiner.js';
import { MEETING_ID, meetingRig, SCOPE, settle } from './rig.js';

describe('meeting runner: state events and isolation from live calls (J3.07)', () => {
  it('state events are not calls', async () => {
    const LINK_MARKER = 'SECRET_LINK_MARKER_99182';
    const DIGITS_MARKER = '8844221199';

    const joiner = scriptedJoiner({
      media: 'text',
      steps: [{ state: 'hold', waiting: true }],
    });
    const rig = meetingRig([{ id: 'channel.meet-browser', joiner }]);

    const journal = createLiveJournal(rig.bus, { clock: rig.clock, maxEventsPerSession: 100, graceMs: 60_000 });
    const liveCalls = createLiveCalls({ bus: rig.bus, journal });

    try {
      const run = rig.runner.start({
        meetingId: MEETING_ID,
        source: { manual: { link: `https://zoom.example/j/${LINK_MARKER}` } },
        target: {
          platform: 'zoom',
          link: `https://zoom.example/j/${LINK_MARKER}`,
          dialIn: { e164: '+13035550199', digits: `${DIGITS_MARKER}#` },
        },
      });
      await settle();

      // Joiner reported waiting; let it in now.
      joiner.admit();
      await settle();

      // Now leave.
      await run.leave('operator');

      // Published meeting.state events under the meeting id for each step.
      const states = rig.events.map((e) => e.data.state);
      expect(states).toEqual(['joining', 'waiting', 'in_meeting', 'left']);

      for (const event of rig.events) {
        expect(event.type).toBe('meeting.state');
        expect(event.meetingId).toBe(MEETING_ID);
        expect(event.scopeId).toBe(SCOPE);
        expect(MEETING_STATE_SCHEMAS.data.safeParse(event.data).success).toBe(true);
      }

      // Live journal and live list hold no entry made by meeting.state events.
      expect(journal.liveSessions(SCOPE)).toEqual([]);
      expect(journal.since(SCOPE, MEETING_ID, 0)).toBeUndefined();
      expect(liveCalls.access(SCOPE).list()).toEqual([]);

      // Markers appear in no event and no log line.
      const serializedEvents = JSON.stringify(rig.events);
      const serializedLogs = JSON.stringify(rig.logs);
      expect(serializedEvents).not.toContain(LINK_MARKER);
      expect(serializedEvents).not.toContain(DIGITS_MARKER);
      expect(serializedLogs).not.toContain(LINK_MARKER);
      expect(serializedLogs).not.toContain(DIGITS_MARKER);
    } finally {
      liveCalls.close();
      journal.close();
    }
  });
});
