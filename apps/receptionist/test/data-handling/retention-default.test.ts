// M5.76: with no period set everything but past meetings is kept; a period is chosen, shown and cleared like any setting,
// and the running service sweeps at start and once a day.
import { describe, expect, it, vi } from 'vitest';
import { startRetention } from '../../src/core/data-handling.js';
import { BY, call, localRecording, PHONE, person, retentionSettings, rig, rows } from './support.js';

const LATER = new Date(Date.now() + 5000 * 86_400_000);
const sweptReport = {
  dryRun: false,
  periods: { transcripts_days: 1, contacts_days: null, recordings_days: null },
  transcripts: { calls: 1, turns: 2, events: 0 },
  recordings: { due: 0, deleted: 0, held: 0 },
  contacts: { people: 0, calls: 0, messages: 0 },
  meetings: { keep_days: 30, deleted: 0 },
  notes: [],
};

describe('retention by default (M5.76)', () => {
  it('keep by default', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, relation: 'imported' });
    await call(r, 1, PHONE, { message: true, recordingId: 'RElocal' });
    localRecording(r, 'RElocal.wav');
    const data = await r.open({ now: LATER });
    const report = await data.retention({ dryRun: false }, BY);
    await data.close();
    expect(report).toMatchObject({
      periods: { transcripts_days: null, contacts_days: null, recordings_days: null },
      transcripts: { calls: 0 },
      recordings: { due: 0 },
      contacts: { people: 0 },
      notes: ['No retention period is set, so everything but past meetings is kept.'],
    });
    expect(await rows(r, 'call_turns')).toBe(2);
    expect(await rows(r, 'messages')).toBe(1);
    expect(await r.graph.getNode('person-a')).toBeDefined();
    expect(await r.store.all("select 1 from audit_log where kind = 'retention_swept'")).toEqual([]);
  });

  it('a period is confirmed when it is set, not when it is cleared', async () => {
    const r = await rig();
    const no = await r.cli(['settings', 'set', 'studio', 'retention.transcripts_days', '30'], 'no');
    expect(no.code).toBe(1);
    expect(no.asked).toHaveLength(1);
    const yes = await r.cli(['settings', 'set', 'studio', 'retention.transcripts_days', '30']);
    expect(yes.err).toBe('');
    const dry = await r.cli(['retention', 'run', 'studio', '--dry-run', '--json']);
    expect(JSON.parse(dry.out)).toMatchObject({
      dry_run: true,
      periods: { transcripts_days: 30, contacts_days: null },
    });
    for (const bad of ['0', '3651', '1.5', 'soon']) {
      expect((await r.cli(['settings', 'set', 'studio', 'retention.transcripts_days', bad])).code, bad).toBe(1);
    }
    const cleared = await r.cli(['settings', 'set', 'studio', 'retention.transcripts_days', 'keep']);
    expect(cleared.asked).toEqual([]);
    const after = await r.cli(['retention', 'run', 'studio', '--dry-run', '--json']);
    expect(JSON.parse(after.out)).toMatchObject({ periods: { transcripts_days: null } });
  });

  it('the service sweeps at start and every day; one failure does not stop the others', async () => {
    vi.useFakeTimers();
    try {
      const swept: string[] = [];
      const warn = vi.fn();
      const schedule = startRetention({
        receptionists: async () => [
          { slug: 'broken', state: 'ready' },
          { slug: 'kept', state: 'ready' },
          { slug: 'half', state: 'removing' },
          { slug: 'studio', state: 'ready' },
        ],
        expires: async (slug) => slug !== 'kept',
        open: async (slug) => ({
          retention: async () => {
            if (slug === 'broken') throw new Error('disk full');
            swept.push(slug);
            return sweptReport;
          },
          close: async () => {},
        }),
        log: { info: vi.fn(), warn },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(swept).toEqual(['studio']);
      expect(warn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(86_400_000);
      expect(swept).toEqual(['studio', 'studio']);
      await schedule.stop();
      await vi.advanceTimersByTimeAsync(86_400_000);
      expect(swept).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a period that is set is shown with the settings', async () => {
    const r = await rig();
    await retentionSettings(r, { contacts_days: 365 });
    const shown = await r.cli(['settings', 'show', 'studio', '--json']);
    expect(shown.out).toContain('365');
  });
});
