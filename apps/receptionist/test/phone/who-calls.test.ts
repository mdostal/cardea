// PANT-4167, PANT-4168: the carrier's record of a finished call fills in a number check its callback did not carry, and
// a name lookup switched on the phone company's own page is taken over. Fictional numbers only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plivoNumbers } from '../../src/adapters/numbers/plivo/adapter.js';
import { withRegistry } from '../../src/assistants/store.js';
import { recordMissedCall } from '../../src/calls/sqlite-store.js';
import { byNumber, markNameLookup } from '../../src/phone/lines.js';
import { followNameLookup } from '../../src/phone/name-lookup.js';
import { fillNumberCheck } from '../../src/phone/number-check-late.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome } from '../store/fixtures.js';

const NUMBER = '+14155550103';
const CALL = '11111111-2222-4333-8444-555555555555';

afterEach(() => vi.unstubAllGlobals());

async function homeWithLine() {
  const home = makeHome();
  const system = await openSystemStore(home);
  const { id, slug } = await addReceptionist(home, system, 'studio');
  await system.close();
  await withRegistry(home, (store) =>
    store.run(
      `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route)
     values (?, ?, ?, 'numbers.plivo', 'channel.phone-plivo', '14155550103', 'route-1')`,
      [NUMBER, id, id],
    ),
  );
  return { home, slug };
}

describe('the number check from the record of a finished call (PANT-4167)', () => {
  async function stored() {
    const { home, slug } = await homeWithLine();
    const file = await openReceptionistFile(home, slug);
    await recordMissedCall(file.store, {
      callId: 'call-1',
      contactId: 'contact-1',
      kind: 'busy',
      startedAt: '2026-03-04T09:00:00.000Z',
      endedAt: '2026-03-04T09:00:00.000Z',
      channelId: 'channel.phone-plivo',
    });
    const check = async () =>
      (await file.store.get<{ number_check: string | null }>('select number_check from calls where id = ?', ['call-1']))
        ?.number_check;
    return { home, slug, file, check };
  }
  const sleep = async () => {};

  it('is read until the record is there, and never overwrites an answer the callback gave', async () => {
    const { home, slug, file, check } = await stored();
    try {
      const answers = [undefined, 'verified' as const];
      const numberCheckOf = vi.fn(async () => answers.shift());
      expect(await fillNumberCheck({ home, slug, numbers: { numberCheckOf }, sleep }, 'call-1', CALL)).toBe('verified');
      expect(numberCheckOf).toHaveBeenCalledTimes(2);
      expect(await check()).toBe('verified');

      const other = { numberCheckOf: async () => 'not_verified' as const };
      await fillNumberCheck({ home, slug, numbers: other, sleep }, 'call-1', CALL);
      expect(await check()).toBe('verified');
    } finally {
      await file.close();
    }
  });

  it('leaves the call as it was when the record never comes, and throws when it cannot be read', async () => {
    const { home, slug, file, check } = await stored();
    try {
      const none = { numberCheckOf: async () => undefined };
      expect(await fillNumberCheck({ home, slug, numbers: none, sleep }, 'call-1', CALL)).toBeUndefined();
      const broken = {
        numberCheckOf: async () => {
          throw new Error('no answer');
        },
      };
      // A phone that closed meanwhile asks nothing more and writes nothing.
      const closed = new AbortController();
      const late = { numberCheckOf: vi.fn(async () => 'verified' as const) };
      const waiting = fillNumberCheck({ home, slug, numbers: late, signal: closed.signal }, 'call-1', CALL);
      closed.abort();
      expect(await waiting).toBeUndefined();
      expect(late.numberCheckOf).not.toHaveBeenCalled();
      await expect(fillNumberCheck({ home, slug, numbers: broken, sleep }, 'call-1', CALL)).rejects.toThrow(
        'no answer',
      );
      expect(await check()).toBeNull();
    } finally {
      await file.close();
    }
  });

  it('Plivo gives it as stir_verification, and 404 while there is no record', async () => {
    const paths: string[] = [];
    const answers = [
      Response.json({ error: 'not found' }, { status: 404 }),
      Response.json({ stir_verification: 'Verified', stir_attestation: 'A' }),
      Response.json({ stir_verification: 'Not Applicable' }),
    ];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      paths.push(new URL(url).pathname);
      return answers.shift();
    });
    const numbers = plivoNumbers('MAEXAMPLE', 'token');
    expect(await numbers.numberCheckOf?.(CALL)).toBeUndefined();
    expect(await numbers.numberCheckOf?.(CALL)).toBe('verified');
    expect(await numbers.numberCheckOf?.(CALL)).toBe('unchecked');
    expect(paths[0]).toBe(`/v1/Account/MAEXAMPLE/Call/${CALL}/`);
    await expect(numbers.numberCheckOf?.('../Number')).rejects.toMatchObject({ kind: 'invalid' });
    expect(paths).toHaveLength(3);
  });
});

describe('a name lookup changed at the phone company (PANT-4168)', () => {
  it('is taken over with the time it was found, and a change made here clears that', async () => {
    const { home } = await homeWithLine();
    const line = await byNumber(home, NUMBER);
    if (line === undefined) throw new Error('no line');
    const says = (on: boolean | undefined) => ({ nameLookupNow: async () => on });
    expect(await followNameLookup(home, says(false), line, () => 1)).toBeUndefined();
    expect(await followNameLookup(home, says(undefined), line, () => 2)).toBeUndefined();
    expect(await followNameLookup(home, {}, line, () => 3)).toBeUndefined();
    expect(await byNumber(home, NUMBER)).toMatchObject({ name_lookup: 0, name_lookup_changed_at: null });

    expect(await followNameLookup(home, says(true), line, () => 4)).toBe(true);
    expect(await followNameLookup(home, says(true), line, () => 5)).toBeUndefined();
    expect(await byNumber(home, NUMBER)).toMatchObject({ name_lookup: 1, name_lookup_changed_at: 4 });

    await markNameLookup(home, NUMBER, false);
    expect(await byNumber(home, NUMBER)).toMatchObject({ name_lookup: 0, name_lookup_changed_at: null });
  });

  it.each([
    ['enabled', true],
    ['disabled', false],
    [true, true],
    [false, false],
    ['something new', undefined],
  ])('Plivo answers %s', async (cnam_lookup, on) => {
    vi.stubGlobal('fetch', async () => Response.json({ cnam_lookup }));
    expect(await plivoNumbers('MAEXAMPLE', 'token').nameLookupNow?.('14155550103')).toBe(on);
  });
});
