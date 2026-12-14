// J3.77: reading the calendar now, from the command line, the operator API and MCP. Each gets the same
// counts and no word of an invitation.
import { afterEach, describe, expect, it } from 'vitest';
import { operations } from '../../src/operations/index.js';
import { type CalendarHome, calendarHome } from '../meetings/service-rig.js';
import { HOST, invite, STRANGER } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('meetings.sync (J3.77)', () => {
  it('sync now, on every surface', async () => {
    h = await calendarHome();
    const alone = await h.run(['meetings', 'sync', SLUG]);
    expect(alone.exitCode).toBe(1);
    expect(alone.err).toContain('only the running service reads calendars');

    const service = await h.open();
    h.calendar.events = [invite(h.in(60)), invite(h.in(120), { uid: 'other', organiser: { address: STRANGER } })];
    const viaCli = async () => JSON.parse((await h?.must(['meetings', 'sync', SLUG, '--json']))?.out ?? '');
    const viaApi = async () => (await service.call('meetings.sync', { slug: SLUG })).body.data;
    const viaMcp = async () => {
      const answer = await (h as CalendarHome).mcp.callTool('meetings.sync', { slug: SLUG });
      return (answer.structuredContent as { data: Record<string, unknown> }).data;
    };
    const counts = { receptionist: SLUG, complete: true, meetings: { held: 1, scheduled: 1 } };
    for (const [index, ask] of [viaCli, viaApi, viaMcp].entries()) {
      h.clock.elapse(11_000);
      await h.quiet();
      const before = h.calendar.reads.length;
      const answer = await ask();
      expect(answer).toMatchObject({ ...counts, changed: index === 0 ? 2 : 0 });
      expect(Object.keys(answer).sort()).toEqual(['changed', 'complete', 'meetings', 'read_at', 'receptionist']);
      expect(h.calendar.reads.length).toBe(before + 1);
      // Asked again at once, it is the same answer and no second read.
      expect(await ask()).toEqual(answer);
      expect(h.calendar.reads.length).toBe(before + 1);
      for (const text of [HOST, STRANGER, 'Example planning', 'MARKER-LINK']) {
        expect(JSON.stringify(answer), text).not.toContain(text);
      }
    }
    const shown = await h.must(['meetings', 'sync', SLUG]);
    expect(shown.out).not.toContain('Example planning');
    expect(operations.get('meetings.sync')).toMatchObject({ surfaces: { cli: true, api: true, mcp: true } });

    const unknown = await service.call('meetings.sync', { slug: 'nobody' });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
  });
});
