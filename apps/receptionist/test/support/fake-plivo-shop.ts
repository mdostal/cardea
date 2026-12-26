// Plivo's number shop as its API reference describes it (https://www.plivo.com/docs/numbers/phone-numbers, read on
// 25 December 2026): the documented filters and no others, at most 20 a page, and a purchase that answers 404 once
// a number is gone. Stands behind the global `fetch`; loopback passes. Fictional 555-01xx numbers only.
import { vi } from 'vitest';

export interface ShopNumber {
  /** Without the plus. */
  number: string;
  city?: string;
  type?: 'fixed' | 'tollfree';
  monthly_rental_rate?: string;
  setup_rate?: string;
  sms_enabled?: boolean;
  restriction?: string | null;
}

const FILTERS = ['country_iso', 'services', 'type', 'pattern', 'city', 'region', 'limit', 'offset'];

/** `count` fictional numbers of an area code, from 555-0100 on. */
export const shelf = (areaCode: string, city: string, count: number, over: Partial<ShopNumber> = {}): ShopNumber[] =>
  Array.from({ length: count }, (_, i) => ({
    number: `1${areaCode}55501${String(i).padStart(2, '0')}`,
    city,
    ...over,
  }));

export function plivoShop(stock: ShopNumber[]) {
  const forSale = new Map(stock.map((one) => [one.number, one]));
  const owned: string[] = [];
  const bought: string[] = [];
  const searches: Record<string, string>[] = [];
  const local = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const at = new URL(url);
    if (at.hostname === '127.0.0.1') return local(url, init);
    if (at.hostname !== 'api.plivo.com') throw new Error(`Unexpected host ${at.hostname}`);
    const path = at.pathname.split('/').slice(4).join('/');
    if (path === '') return Response.json({ account_type: 'standard' });
    if (path === 'Number/')
      return Response.json({ objects: owned.map((number) => ({ number })), meta: { next: null } });
    const one = /^PhoneNumber\/(\d+)\/$/.exec(path)?.[1];
    if (one !== undefined && init.method === 'POST') {
      if (!forSale.delete(one)) return new Response('{}', { status: 404 });
      owned.push(one);
      bought.push(one);
      return Response.json({ status: 'fulfilled' });
    }
    if (path !== 'PhoneNumber/') throw new Error(`Unexpected path ${path}`);
    const q = Object.fromEntries(at.searchParams);
    const unknown = Object.keys(q).filter((name) => !FILTERS.includes(name));
    if (unknown.length > 0) throw new Error(`Plivo documents no filter ${unknown.join(', ')}`);
    if (q.city !== undefined && q.type !== 'local') throw new Error('city is for the local type only');
    searches.push(q);
    const [limit, offset] = [Math.min(20, Number(q.limit ?? 20)), Number(q.offset ?? 0)];
    const fits = [...forSale.values()].filter(
      ({ number, city, type = 'fixed' }) =>
        // Everything on these shelves is a number of the United States.
        q.country_iso === 'US' &&
        number.startsWith(`1${q.pattern ?? ''}`) &&
        (q.city === undefined || city === q.city) &&
        (q.type === undefined || (q.type === 'tollfree') === (type === 'tollfree')),
    );
    const more = offset + limit < fits.length;
    return Response.json({
      meta: { limit, offset, next: more ? `?offset=${offset + limit}` : null },
      objects: fits.slice(offset, offset + limit).map((row) => ({
        type: 'fixed',
        voice_enabled: true,
        sms_enabled: true,
        monthly_rental_rate: '0.50000',
        setup_rate: '0.00000',
        restriction: null,
        ...row,
      })),
    });
  });
  return {
    searches,
    bought,
    /** Somebody else buys it. */
    take: (number: string) => forSale.delete(number.replace('+', '')),
  };
}
