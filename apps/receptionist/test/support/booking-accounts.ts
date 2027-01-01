// Cal.com and Calendly as one fake `fetch` (PANT-3608): an account with event types, hours and free times on each,
// answering as their documents say. Cal.com lists event types only by the account's own username, as it may in real
// life; anything it was not taught is a 404. No network. The key, the names and the addresses are invented.
import { bookingCalcomDescriptor } from '../../src/adapters/booking/calcom/index.js';
import { bookingCalendlyDescriptor } from '../../src/adapters/booking/calendly/index.js';

export const CALCOM_KEY = 'calcom-test-key-SENTINEL0BOOKING0000000001';
export const CALENDLY_TOKEN = 'eyJSENTINEL0CALENDLY0TOKEN00000000000001';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface BookingAccounts {
  fetch: typeof globalThis.fetch;
  /** `GET /v2/slots?...` and so on, in order; never a header. */
  asked: string[];
  /** The two booking adapters over this fake, to put in the place of the shipped ones. */
  adapters: ReturnType<typeof bookingCalcomDescriptor>[];
}

/** Free from 15:00 to 17:00 UTC on each of the next days. */
const freeTimes = (now: number): string[] =>
  [1, 2, 3].flatMap((day) =>
    [15, 16].map((hour) => {
      const at = new Date(now + day * 86_400_000);
      at.setUTCHours(hour, 0, 0, 0);
      return at.toISOString();
    }),
  );

export function bookingAccounts(): BookingAccounts {
  const asked: string[] = [];
  const free = freeTimes(Date.now());
  const within = (url: URL, from: string, to: string) =>
    free.filter((at) => at >= (url.searchParams.get(from) ?? '') && at <= (url.searchParams.get(to) ?? '9'));

  const calcom = (method: string, url: URL): Response => {
    const { pathname, searchParams } = url;
    if (method !== 'GET') return json({}, 404);
    if (pathname === '/v2/me') return json({ data: { username: 'riley', timeZone: 'Europe/London' } });
    if (pathname === '/v2/schedules/default') {
      return json({
        data: {
          timeZone: 'America/Chicago',
          availability: [
            {
              days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
              startTime: '10:00',
              endTime: '16:30',
            },
          ],
        },
      });
    }
    if (pathname === '/v2/event-types') {
      return json({
        data:
          searchParams.get('username') === 'riley'
            ? [
                {
                  id: 101,
                  slug: 'intro',
                  title: 'Intro call',
                  lengthInMinutes: 30,
                  bookingUrl: 'https://book.example.com/intro',
                },
                { id: 102, slug: 'deep', title: 'Deep dive', lengthInMinutes: 60 },
              ]
            : [],
      });
    }
    if (pathname === '/v2/slots') {
      const data: Record<string, { start: string }[]> = {};
      for (const at of within(url, 'start', 'end')) {
        data[at.slice(0, 10)] = [...(data[at.slice(0, 10)] ?? []), { start: at }];
      }
      return json({ data });
    }
    return json({}, 404);
  };

  const calendly = (method: string, url: URL): Response => {
    const { origin, pathname } = url;
    if (method !== 'GET') return json({}, 404);
    if (pathname === '/users/me') {
      return json({ resource: { uri: `${origin}/users/riley`, timezone: 'America/New_York' } });
    }
    if (pathname === '/event_types') {
      return json({
        collection: [
          {
            uri: `${origin}/event_types/et_intro`,
            name: 'First chat',
            slug: 'first-chat',
            duration: 20,
            active: true,
            scheduling_url: 'https://meet.example.com/first-chat',
          },
        ],
      });
    }
    if (pathname === '/event_type_available_times') {
      return json({
        collection: within(url, 'start_time', 'end_time').map((start_time) => ({ start_time, status: 'available' })),
      });
    }
    return json({}, 404);
  };

  const fake: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url.host}${url.pathname}${url.search}`);
    const auth = new Headers(init?.headers).get('authorization');
    if (url.host === 'api.cal.com') return auth === `Bearer ${CALCOM_KEY}` ? calcom(method, url) : json({}, 401);
    if (url.host === 'api.calendly.com') {
      return auth === `Bearer ${CALENDLY_TOKEN}` ? calendly(method, url) : json({}, 401);
    }
    return json({}, 404);
  };
  return {
    fetch: fake,
    asked,
    adapters: [bookingCalcomDescriptor({ fetchImpl: fake }), bookingCalendlyDescriptor({ fetchImpl: fake })],
  };
}
