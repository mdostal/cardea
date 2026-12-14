// Composition root wiring for booking operations (d4-booking-contract, D4.16).
import { createBookingService, openBookingStore } from '../booking/index.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import type { HomePath } from '../home/resolve.js';
import type { BookingServices } from '../operations/types.js';
import { parseSlug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import { withReceptionistFile } from './meetings-access.js';

export interface BookingServicesDeps {
  open(home: HomePath): HomeRuntime;
}

export function createBookingServices(deps: BookingServicesDeps): BookingServices {
  async function withService<T>(
    home: HomePath,
    rawSlug: string,
    fn: (service: ReturnType<typeof createBookingService>) => Promise<T>,
  ): Promise<T> {
    const parsed = parseSlug(rawSlug);
    if (!parsed.ok) throw new Error(parsed.reason);
    const { slug } = parsed;
    return withReceptionistFile(home, slug, async (db) => {
      const runtime = deps.open(home);
      try {
        const store = await openBookingStore(db);
        let adapter: BookingAdapter | undefined;
        try {
          const resolved = await runtime.resolver.get(slug, BOOKING_CAPABILITY);
          if (resolved.ok) adapter = resolved.instance as BookingAdapter;
        } catch {
          adapter = undefined;
        }
        return await fn(createBookingService(store, adapter));
      } finally {
        await runtime.close();
      }
    });
  }

  return {
    list: (home, slug, limit) => withService(home, slug, (svc) => svc.list(limit)),
    approve: (home, slug, id, email) => withService(home, slug, (svc) => svc.approve(id, email)),
    refuse: (home, slug, id) => withService(home, slug, (svc) => svc.refuse(id)),
    cancel: (home, slug, id) => withService(home, slug, (svc) => svc.cancel(id)),
  };
}
