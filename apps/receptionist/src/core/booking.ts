// Composition root wiring for booking operations (d4-booking-contract, D4.16).
import { createBookingService, openBookingStore } from '../booking/index.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import type { HomePath } from '../home/resolve.js';
import type { BookingServices } from '../operations/types.js';
import { openReceptionistStore } from '../store/receptionist-store.js';
import { parseSlug } from '../store/slug.js';
import type { AdapterRuntime } from './adapters.js';

export interface BookingServicesDeps {
  open(home: HomePath): Promise<AdapterRuntime>;
}

export function createBookingServices(deps: BookingServicesDeps): BookingServices {
  async function withService<T>(
    home: HomePath,
    slug: string,
    fn: (service: ReturnType<typeof createBookingService>) => Promise<T>,
  ): Promise<T> {
    const validSlug = parseSlug(slug);
    const db = await openReceptionistStore(home, validSlug);
    const runtime = await deps.open(home);
    try {
      const store = await openBookingStore(db);
      let adapter: BookingAdapter | undefined;
      try {
        adapter = (await runtime.resolver.get(validSlug, BOOKING_CAPABILITY)) as BookingAdapter | undefined;
      } catch {
        adapter = undefined;
      }
      return await fn(createBookingService(store, adapter));
    } finally {
      await runtime.close();
      await db.close();
    }
  }

  return {
    list: (home, slug, limit) => withService(home, slug, (svc) => svc.list(limit)),
    approve: (home, slug, id) => withService(home, slug, (svc) => svc.approve(id)),
    refuse: (home, slug, id) => withService(home, slug, (svc) => svc.refuse(id)),
    cancel: (home, slug, id) => withService(home, slug, (svc) => svc.cancel(id)),
  };
}
