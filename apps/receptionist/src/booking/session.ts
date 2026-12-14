// Booking coordinator for one conversation session (d4-booking-contract, D4.14–D4.17).
//
// - Holds the offered slots in code (`optionId -> BookingSlot`). The model only sees option IDs
//   and formatted free times; it never sees calendar events, busy times, or other callers' bookings.
// - Wraps the OutputGuard so if the model states a clock time not in the offered list, the reply
//   is replaced with fixed text offering the real free times.
// - Handles `{ type: 'select', optionId }`: books (in `book` mode) or holds (in `hold` mode),
//   and on `slot_taken` refreshes free slots and offers two other times.
import {
  type ContactRef,
  type ContentPart,
  type ConversationState,
  type OutputGuard,
  type ReplyEvent,
  systemNotice,
} from '@cardea/conversation';
import { type BookingAdapter, BookingError, type BookingSlot } from '../contracts/booking.js';
import {
  formatBookedLine,
  formatEmailReadback,
  formatHeldLine,
  formatOfferLine,
  formatSlotTakenLine,
  formatSlotTime,
  mentionsUnofferedTime,
} from './format.js';
import type { BookingStore } from './store.js';

export interface BookingSessionSettings {
  mode: 'off' | 'hold' | 'book';
  event_type?: string;
  days_ahead: number;
  daily_limit: number;
  time_zone: string;
}

export interface OfferedOption {
  optionId: string;
  slot: BookingSlot;
  label: string;
}

export interface BookingSessionOptions {
  adapter: BookingAdapter;
  store: BookingStore;
  settings: BookingSessionSettings;
  contact: ContactRef;
  /** Caller's IANA time zone when known; otherwise operator's `settings.time_zone` is used and said so. */
  callerTimeZone?: string;
  /** Current clock time in ms. */
  now(): number;
  /** Optional attested phone number from the channel (never the internal contactId). */
  attestedPhone?: string;
  /** Optional confirmed email address (after read-back). */
  confirmedEmail?: string;
  /** Whether the provider requires an email address (defaults to true for Cal.com). */
  requiresEmail?: boolean;
}

export interface BookingSession {
  /** Loads up to 3 free slots for the configured event type and window. */
  refreshOffers(signal: AbortSignal, maxCount?: number): Promise<readonly OfferedOption[]>;
  /** Currently offered option IDs for the conversation engine's `allowedOptions` hook. */
  allowedOptions(): readonly string[];
  /** Currently offered options (for inspection/tests). */
  offered(): readonly OfferedOption[];
  /** Context parts for the model: only free option IDs and times, never busy events or other callers. */
  contextParts(): readonly ContentPart[];
  /** Wraps an `OutputGuard` to block any model reply that mentions a time not in the offered list. */
  wrapGuard(base: OutputGuard): OutputGuard;
  /** Handles a valid `select` action from the conversation engine. */
  onSelect(optionId: string, state: Readonly<ConversationState>): Promise<{ say: string; end?: boolean }>;
}

const MAX_INITIAL_OFFERS = 3;
const MAX_RETRY_OFFERS = 2;

export function createBookingSession(opts: BookingSessionOptions): BookingSession {
  const { adapter, store, settings, contact } = opts;
  const callerZoneKnown = Boolean(opts.callerTimeZone);
  const displayTimeZone = opts.callerTimeZone ?? settings.time_zone;
  let currentOffers: OfferedOption[] = [];
  let offerSeq = 0;
  let readBackEmail: string | undefined;
  const requiresEmail = opts.requiresEmail ?? true;

  function setOffers(slots: readonly BookingSlot[], maxCount: number): readonly OfferedOption[] {
    currentOffers = slots.slice(0, maxCount).map((slot) => {
      offerSeq += 1;
      return {
        optionId: `slot-${offerSeq}`,
        slot,
        label: formatSlotTime(slot.start, displayTimeZone),
      };
    });
    return currentOffers;
  }

  async function fetchSlots(signal: AbortSignal): Promise<BookingSlot[]> {
    if (settings.mode === 'off' || !settings.event_type) return [];
    const fromMs = opts.now();
    const toMs = fromMs + settings.days_ahead * 86_400_000;
    return adapter.slots(
      {
        eventTypeId: settings.event_type,
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        timeZone: displayTimeZone,
      },
      signal,
    );
  }

  return {
    async refreshOffers(signal: AbortSignal, maxCount = MAX_INITIAL_OFFERS): Promise<readonly OfferedOption[]> {
      const slots = await fetchSlots(signal);
      return setOffers(slots, maxCount);
    },

    allowedOptions(): readonly string[] {
      return currentOffers.map((o) => o.optionId);
    },

    offered(): readonly OfferedOption[] {
      return currentOffers;
    },

    contextParts(): readonly ContentPart[] {
      if (settings.mode === 'off' || currentOffers.length === 0) return [];
      const lines = currentOffers.map((o) => `- ${o.optionId}: ${o.label}`);
      const tzNote = callerZoneKnown
        ? `Times are in the caller's time zone (${displayTimeZone}).`
        : `Times are in the operator's time zone (${displayTimeZone}); state that clearly.`;
      return [
        systemNotice(
          [
            'Available appointment times (offer ONLY these; never invent or state any other time, and never discuss anything else on the calendar):',
            ...lines,
            tzNote,
            'When the caller chooses one of these times, respond with action { "type": "select", "optionId": "<id>" }.',
          ].join('\n'),
        ),
      ];
    },

    wrapGuard(base: OutputGuard): OutputGuard {
      return (event, ctx) => {
        const baseResult = base(event, ctx);
        if (currentOffers.length === 0) return baseResult;
        if ('verdict' in baseResult && baseResult.verdict !== 'allow') return baseResult;
        const reply: ReplyEvent = 'verdict' in baseResult ? event : baseResult;
        if (reply.type !== 'reply') return baseResult;
        const text = reply.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
        const labels = currentOffers.map((o) => o.label);
        if (mentionsUnofferedTime(text, labels)) {
          const replacement = formatOfferLine(
            currentOffers.map((o) => o.slot),
            displayTimeZone,
            callerZoneKnown,
          );
          return {
            type: 'reply',
            reply: {
              sessionId: reply.reply.sessionId,
              parts: [{ type: 'text', text: replacement, origin: 'system_notice' }],
            },
          };
        }
        return baseResult;
      };
    },

    async onSelect(optionId: string, state: Readonly<ConversationState>): Promise<{ say: string; end?: boolean }> {
      const chosen = currentOffers.find((o) => o.optionId === optionId);
      if (!chosen) {
        return {
          say:
            currentOffers.length > 0
              ? formatOfferLine(
                  currentOffers.map((o) => o.slot),
                  displayTimeZone,
                  callerZoneKnown,
                )
              : 'That option is not available. I can take a message instead.',
          end: false,
        };
      }

      const attendeeName = state.facts.name?.trim() || state.facts.caller_name?.trim() || 'Caller';
      const statedEmail = state.facts.email?.trim() || undefined;
      let attendeeEmail = opts.confirmedEmail;
      if (requiresEmail && !attendeeEmail) {
        if (!statedEmail) {
          return {
            say: 'To book that time, what email address should I use for the confirmation? If you prefer not to give one, I can take a message with your preferred time.',
            end: false,
          };
        }
        if (readBackEmail !== statedEmail) {
          readBackEmail = statedEmail;
          return {
            say: formatEmailReadback(statedEmail),
            end: false,
          };
        }
        attendeeEmail = statedEmail;
      }
      // Never pass the internal contactId (ct_...) as a phone number; use only the channel-attested number.
      const attendeePhone = opts.attestedPhone;
      const note = state.facts.reason?.trim() || state.facts.topic?.trim() || undefined;
      const nowIso = new Date(opts.now()).toISOString();

      if (settings.mode === 'hold') {
        await store.create({
          contactId: contact.contactId,
          eventTypeId: chosen.slot.eventTypeId,
          slotStart: chosen.slot.start,
          slotEnd: chosen.slot.end,
          state: 'requested',
          attendeeName,
          attendeeEmail,
          attendeePhone,
          attendeeTimeZone: displayTimeZone,
          note,
          now: nowIso,
        });
        currentOffers = [];
        return {
          say: formatHeldLine(chosen.slot.start, displayTimeZone, callerZoneKnown),
          end: true,
        };
      }

      // `book` mode: enforce daily limit, then book via adapter.
      const todayPrefix = nowIso.slice(0, 10);
      if ((await store.countBookedOnDay(todayPrefix)) >= settings.daily_limit) {
        await store.create({
          contactId: contact.contactId,
          eventTypeId: chosen.slot.eventTypeId,
          slotStart: chosen.slot.start,
          slotEnd: chosen.slot.end,
          state: 'requested',
          attendeeName,
          attendeeEmail,
          attendeePhone,
          attendeeTimeZone: displayTimeZone,
          note,
          now: nowIso,
        });
        currentOffers = [];
        return {
          say: formatHeldLine(chosen.slot.start, displayTimeZone, callerZoneKnown),
          end: true,
        };
      }

      try {
        const booked = await adapter.book(
          {
            slot: chosen.slot,
            attendee: {
              name: attendeeName,
              ...(attendeeEmail ? { email: attendeeEmail } : {}),
              ...(attendeePhone ? { phone: attendeePhone } : {}),
              timeZone: displayTimeZone,
            },
            ...(note ? { note } : {}),
          },
          AbortSignal.timeout(10_000),
        );
        await store.create({
          contactId: contact.contactId,
          eventTypeId: chosen.slot.eventTypeId,
          slotStart: booked.start,
          slotEnd: booked.end ?? chosen.slot.end,
          state: 'booked',
          providerBookingId: booked.bookingId,
          attendeeName,
          attendeeEmail,
          attendeePhone,
          attendeeTimeZone: displayTimeZone,
          note,
          now: nowIso,
        });
        currentOffers = [];
        return {
          say: formatBookedLine(booked.start, displayTimeZone, callerZoneKnown),
          end: true,
        };
      } catch (error) {
        if (error instanceof BookingError && error.reason === 'slot_taken') {
          const fresh = await fetchSlots(AbortSignal.timeout(10_000));
          const alternatives = fresh.filter(
            (s) => new Date(s.start).getTime() !== new Date(chosen.slot.start).getTime(),
          );
          setOffers(alternatives, MAX_RETRY_OFFERS);
          return {
            say: formatSlotTakenLine(alternatives, displayTimeZone, callerZoneKnown),
            end: alternatives.length === 0,
          };
        }
        throw error;
      }
    },
  };
}
