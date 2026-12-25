// Composition root wiring for booking operations (d4-booking-contract, D4.16).
import { refreshBrief, showBrief } from '../booking/brief.js';
import { createBookingService, NO_EVENT_TYPE, openBookingStore, withDefaultEventType } from '../booking/index.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import type { BookingAdapter } from '../contracts/booking.js';
import type { HomePath } from '../home/resolve.js';
import type { BookingServices } from '../operations/types.js';
import { type BookingCreateMode, bookingOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { parseSlug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import { withReceptionistFile } from './meetings-access.js';

export interface BookingServicesDeps {
  open(home: HomePath): HomeRuntime;
  /** The clock a request is expired against (PANT-3416); the real one when absent. */
  now?(): number;
}

export function createBookingServices(deps: BookingServicesDeps): BookingServices {
  async function withService<T>(
    home: HomePath,
    rawSlug: string,
    fn: (service: ReturnType<typeof createBookingService>, mode: BookingCreateMode) => Promise<T>,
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
        // A calendar with one meeting type of its own books it when none is chosen (PANT-3418).
        const settings = withDefaultEventType(bookingOf((await readSettings(db)).document), adapter);
        return await fn(
          createBookingService(store, adapter, {
            ...(settings.event_type ? { event_type: settings.event_type } : {}),
            time_zone: settings.time_zone,
            meet_link: settings.meet_link,
            ...(deps.now ? { now: deps.now } : {}),
          }),
          settings.create_mode,
        );
      } finally {
        await runtime.close();
      }
    });
  }

  return {
    async cannotBook(home, raw) {
      const parsed = parseSlug(raw);
      if (!parsed.ok) throw new Error(parsed.reason);
      const { slug } = parsed;
      return withReceptionistFile(home, slug, async (db) => {
        const settings = bookingOf((await readSettings(db)).document);
        if (settings.mode === 'off' || settings.event_type) return null;
        const runtime = deps.open(home);
        try {
          const resolved = await runtime.resolver.get(slug, BOOKING_CAPABILITY);
          // No booking calendar connected: there is nothing it was meant to book with.
          if (!resolved.ok) return null;
          return withDefaultEventType(settings, resolved.instance as BookingAdapter).event_type ? null : NO_EVENT_TYPE;
        } catch {
          return null;
        } finally {
          await runtime.close();
        }
      });
    },
    async brief(home, raw, id, refresh) {
      const parsed = parseSlug(raw);
      if (!parsed.ok) throw new Error(parsed.reason);
      return withReceptionistFile(home, parsed.slug, (db) => (refresh ? refreshBrief(db, id) : showBrief(db, id)));
    },
    async list(home, raw, limit) {
      const parsed = parseSlug(raw);
      if (!parsed.ok) throw new Error(parsed.reason);
      return withReceptionistFile(home, parsed.slug, async (db) => {
        const bookings = await (await openBookingStore(db)).list(limit);
        return Promise.all(
          bookings.map(async (b) => ({ ...b, brief: b.state === 'booked' ? await showBrief(db, b.id) : null })),
        );
      });
    },
    approve: (home, slug, id, email, busy) =>
      withService(home, slug, (svc) => svc.approve(id, email, undefined, busy ?? {})),
    refuse: (home, slug, id) => withService(home, slug, (svc) => svc.refuse(id)),
    cancel: (home, slug, id) => withService(home, slug, (svc) => svc.cancel(id)),
    // MCP only ever holds: `holdOnly` overrides the receptionist's `booking.create_mode`.
    create: (home, slug, meeting, opts) =>
      withService(home, slug, (svc, mode) =>
        svc.create(meeting, {
          mode: opts?.holdOnly ? 'hold' : mode,
          ...(opts?.overBusy ? { overBusy: true } : {}),
        }),
      ),
    reschedule: (home, slug, id, to) => withService(home, slug, (svc) => svc.reschedule(id, to)),
  };
}
