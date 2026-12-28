// PANT-3530: `house_rules.delivery` decides whether a taken message or a booking is pushed at once, left for the daily
// list, or pushed only when the caller's value score reaches `delivery_score`. A handover and an approval always go.
// Invented ids only.
import { describe, expect, it } from 'vitest';
import { deliversNow, storedDeliversNow } from '../../src/push/delivery.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { initialised } from '../control/ui/support.js';
import { slug } from '../store/fixtures.js';

const AT = '2026-03-02T10:00:00.000Z';

describe('whether an item goes out at once', () => {
  it('follows the mode, and an urgent message always goes', () => {
    expect(deliversNow('now', 70, { urgent: false })).toBe(true);
    expect(deliversNow('daily', 70, { score: 99, urgent: false })).toBe(false);
    expect(deliversNow('daily', 70, { urgent: true })).toBe(true);
    expect(deliversNow('above_score', 70, { score: 70, urgent: false })).toBe(true);
    expect(deliversNow('above_score', 70, { score: 69, urgent: false })).toBe(false);
    expect(deliversNow('above_score', 70, { urgent: false })).toBe(false);
  });
});

describe('the stored delivery rule', () => {
  it('holds messages under daily and above_score, by the caller’s latest booking rating', async () => {
    const home = await initialised();
    const file = await openReceptionistFile(home, slug('studio'));
    const set = async (house_rules: Record<string, unknown>) => {
      const { document } = await readSettings(file.store);
      await file.store.run('update settings set document = ?', [JSON.stringify({ ...document, house_rules })]);
    };
    try {
      const message = (id: string, contact: string, note: string | null) =>
        file.store.run(
          `insert into messages (id, contact_id, note, summary, summary_provenance, created_at)
            values (?, ?, ?, 'A message', 'summary', ?)`,
          [id, contact, note, AT],
        );
      await message('m-rated', 'ct_rated', null);
      await message('m-unrated', 'ct_unrated', null);
      await message('m-urgent', 'ct_unrated', 'URGENT: the server is down');
      await file.store.run(
        `insert into booking_requests (id, contact_id, event_type_id, slot_start, state, attendee_name,
          attendee_time_zone, created_at, updated_at) values ('bk-1', 'ct_rated', 'e1', ?, 'held', 'A', 'UTC', ?, ?)`,
        [AT, AT, AT],
      );
      await file.store.run(
        `insert into value_ratings (item_kind, channel_id, item_id, version, score, band, thin, kind, reasons_json,
          claims_json, red_flags_json, sources_json, fingerprint, request_hash, rated_at)
          values ('booking', '', 'bk-1', 1, 80, 'operator', 0, 'buy', '[]', '[]', '[]', '[]', 'f', 'h', ?)`,
        [AT],
      );
      const goes = (id: string, kind: 'message' | 'handover' = 'message') =>
        storedDeliversNow(home, 'studio', kind, id);

      expect(await goes('m-unrated')).toBe(true);
      await set({ delivery: 'daily' });
      expect(await goes('m-rated')).toBe(false);
      expect(await goes('m-urgent')).toBe(true);
      expect(await goes('call-1', 'handover')).toBe(true);
      await set({ delivery: 'above_score', delivery_score: 75 });
      expect(await goes('m-rated')).toBe(true);
      expect(await goes('m-unrated')).toBe(false);
      await set({ delivery: 'above_score', delivery_score: 90 });
      expect(await goes('m-rated')).toBe(false);
    } finally {
      await file.close();
    }
  });
});
