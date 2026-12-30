// PANT-3654: when Cardea is back, a call the phone company lists that Cardea never saw shows as missed with its time,
// once, and a call from before the number was connected is never shown. Plivo's list is read from its Retrieve all
// calls endpoint, and its fallback address is given with the answer address. Fictional numbers only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { withRegistry } from '../../src/assistants/store.js';
import { createCallRecordsAccess } from '../../src/calls/sqlite-store.js';
import type { CarrierCall } from '../../src/contracts/index.js';
import { byNumber } from '../../src/phone/lines.js';
import { checkUnseen } from '../../src/phone/unseen.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome } from '../store/fixtures.js';

const NUMBER = '+14155550103';
const CONNECTED = Date.parse('2026-03-04T08:00:00.000Z');

afterEach(() => vi.unstubAllGlobals());

async function homeWithLine(connectedAt: number | null) {
  const home = makeHome();
  const system = await openSystemStore(home);
  const { id, slug } = await addReceptionist(home, system, 'studio');
  await system.close();
  await withRegistry(home, (store) =>
    store.run(
      `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route, connected_at)
     values (?, ?, ?, 'numbers.plivo', 'channel.phone-plivo', '14155550103', 'route-1', ?)`,
      [NUMBER, id, id, connectedAt],
    ),
  );
  const line = await byNumber(home, NUMBER);
  if (line === undefined) throw new Error('no line');
  return { home, slug, line };
}

const call = (id: string, endedAt: string): CarrierCall => ({
  carrierCallId: id,
  from: '+14155550123',
  startedAt: endedAt,
  endedAt,
});

describe('calls Cardea never saw (PANT-3654)', () => {
  it('shows each as missed with its time, once, and none from before the number was connected', async () => {
    const { home, slug, line } = await homeWithLine(CONNECTED);
    const incomingSince = vi.fn(async () => [
      call('before-connected', '2026-03-04T07:59:00.000Z'),
      call('while-away', '2026-03-04T09:00:00.000Z'),
    ]);
    const pushed: string[] = [];
    const deps = {
      home,
      numbers: { incomingSince },
      missed: (_slug: string, callId: string) => pushed.push(callId),
      now: () => Date.parse('2026-03-04T10:00:00.000Z'),
    };
    expect(await checkUnseen(deps, line)).toBe(1);
    expect(incomingSince).toHaveBeenCalledWith('14155550103', CONNECTED);
    expect(pushed).toEqual(['while-away']);

    // Read again from an older point: the same call is not kept or pushed twice.
    expect(await checkUnseen(deps, line)).toBe(0);
    expect(pushed).toEqual(['while-away']);
    const after = await byNumber(home, NUMBER);
    expect(after?.missed_checked_at).toBe(Date.parse('2026-03-04T10:00:00.000Z'));

    const file = await openReceptionistFile(home, slug);
    try {
      const calls = await createCallRecordsAccess(file.store).listCalls({ limit: 10 });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ missed: 'unseen', startedAt: '2026-03-04T09:00:00.000Z' });
      // The number and the line are kept with the call, so it can be called back (PANT-3747).
      expect(calls[0]).toMatchObject({ callerNumber: '+14155550123', numberWithheld: false, lineId: line.line_id });
      expect(line.line_id).toMatch(/^ln_[0-9a-f]+$/);
    } finally {
      await file.close();
    }
  });

  it('a number from before this check starts it now and reads nothing', async () => {
    const { home, line } = await homeWithLine(null);
    const incomingSince = vi.fn(async () => [call('old', '2026-03-04T09:00:00.000Z')]);
    expect(await checkUnseen({ home, numbers: { incomingSince }, now: () => 5 }, line)).toBe(0);
    expect(incomingSince).not.toHaveBeenCalled();
    expect((await byNumber(home, NUMBER))?.missed_checked_at).toBe(5);
  });

  it('Plivo lists the inbound calls to the number that were never answered', async () => {
    const asked: URL[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const at = new URL(url);
      asked.push(at);
      const first = at.searchParams.get('offset') === '0';
      return Response.json({
        meta: { next: first ? '/v1/Account/MAEXAMPLE/Call/?offset=20' : null },
        objects: first
          ? [
              {
                call_uuid: 'aaaa-1',
                from_number: '14155550123',
                answer_time: '',
                initiation_time: '2026-03-04 09:00:00+00:00',
                end_time: '2026-03-04 09:00:30+00:00',
              },
              {
                call_uuid: 'aaaa-2',
                from_number: '14155550124',
                answer_time: '2026-03-04 09:10:01+00:00',
                initiation_time: '2026-03-04 09:10:00+00:00',
                end_time: '2026-03-04 09:12:00+00:00',
              },
            ]
          : [
              {
                call_uuid: 'aaaa-3',
                from_number: '14155550125',
                answer_time: null,
                initiation_time: '2026-03-04 07:00:00',
                end_time: '2026-03-04 07:00:10',
              },
            ],
      });
    });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-05T00:00:00.000Z') });
    try {
      const found = await plivoNumbers('MAEXAMPLE', 'token').incomingSince?.('14155550103', CONNECTED);
      expect(found).toEqual([
        {
          carrierCallId: 'aaaa-1',
          from: '+14155550123',
          startedAt: '2026-03-04T09:00:00.000Z',
          endedAt: '2026-03-04T09:00:30.000Z',
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
    expect(asked).toHaveLength(2);
    expect(asked[0]?.pathname).toBe('/v1/Account/MAEXAMPLE/Call/');
    expect(Object.fromEntries(asked[0]?.searchParams ?? [])).toEqual({
      call_direction: 'inbound',
      to_number: '14155550103',
      end_time__gte: '2026-03-03 08:00:00',
      limit: '20',
      offset: '0',
    });
  });

  it('Plivo is given the fallback address with the answer address, and an empty one clears it', async () => {
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    let app: Record<string, string> = {};
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(String(init.body ?? 'null'));
      sent.push({ method: String(init.method ?? 'GET'), path, body });
      if (path.endsWith('/Number/14155550103/')) return Response.json({ application: app.app_name ? '7' : null });
      if (path.endsWith('/Application/') && body) {
        app = body;
        return Response.json({ app_id: '7' });
      }
      if (path.endsWith('/Application/7/') && body) {
        app = { ...app, ...body };
        return Response.json({ message: 'changed' });
      }
      return Response.json(app);
    });
    const numbers = plivoNumbers('MAEXAMPLE', 'token');
    expect(numbers.fallback).toBe(true);
    const voiceUrl = 'https://cardea.example.test/hooks/route-1/voice';
    await numbers.bind('14155550103', { voiceUrl, fallbackUrl: 'https://backup.example.test/answer' });
    expect(app).toMatchObject({
      answer_url: voiceUrl,
      fallback_answer_url: 'https://backup.example.test/answer',
      fallback_method: 'POST',
    });
    await numbers.bind('14155550103', { voiceUrl, fallbackUrl: null });
    expect(app.fallback_answer_url).toBe('');
    await expect(
      numbers.bind('14155550103', { voiceUrl, fallbackUrl: 'http://backup.example.test/answer' }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});
