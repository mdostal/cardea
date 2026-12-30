// Booking coordinator for one conversation session (d4-booking-contract, D4.14–D4.17).
//
// - Holds the offered slots in code (`optionId -> BookingSlot`). The model only sees option IDs
//   and formatted free times; it never sees calendar events, busy times, or other callers' bookings.
// - Wraps the OutputGuard so if the model states a clock time not in the offered list, the reply
//   is replaced with fixed text offering the real free times.
// - Handles `{ type: 'select', optionId }`: books (in `book` mode) or holds (in `hold` mode),
//   and on `slot_taken` refreshes free slots and offers two other times.
// - Reads an email address back, and uses it only after the caller's own yes (`heard`).
// - Handles `{ type: 'send_link' }` (PANT-2727): in `book` mode with a `LinkSender`, mints one one-use
//   link and sends it to the confirmed address, at most once per call, and records it on a booking row.
import {
  type ContactRef,
  type ContentPart,
  type ConversationState,
  type OutputGuard,
  type ReplyEvent,
  systemNotice,
} from '@cardea/conversation';
import {
  type BookingAdapter,
  BookingError,
  BookingLinkSchema,
  type BookingRequest,
  type BookingSlot,
} from '../contracts/booking.js';
import { CHECKING_TIMES, FREE_TIMES, NO_CALENDAR, NO_FREE_TIMES } from '../screening/free-times.js';
import { emailFrom, givesNone, yesOrNo } from './email.js';
import {
  formatBookedLine,
  formatChoiceLine,
  formatEmailReadback,
  formatHeldLine,
  formatOfferLine,
  formatShortSlot,
  formatSlotTakenLine,
  formatSlotTime,
  labelMeant,
  labelsNamed,
  mentionsUnofferedTime,
  spokenZone,
} from './format.js';
import {
  LINK_ALREADY_SENT,
  LINK_NEEDS_EMAIL,
  LINK_NOT_SENT,
  LINK_SENT,
  LINK_UNAVAILABLE,
  LINK_VALID_HOURS,
  type LinkSender,
} from './link.js';
import { dayWord, filterByNotice, pickAskedSlots, pickSpreadSlots, withinWorkingHours } from './pick.js';
import { createBookingService } from './service.js';
import type { BookingStore, NewBookingRecord, StoredBooking } from './store.js';
import { mayBeBooked } from './uncertain.js';

export interface BookingSessionSettings {
  reschedule_mode?: 'hold' | 'book';
  mode: 'off' | 'hold' | 'book';
  event_type?: string;
  days_ahead: number;
  daily_limit: number;
  notice_hours?: number;
  time_zone: string;
  /** Whether a booking made here asks the provider for a video link; absent leaves it to the provider. */
  meet_link?: boolean;
}

/**
 * Where the lookup of free times stands (PANT-3418): `idle` before it starts, `pending` while the calendar is
 * asked, `ready` once it answered and `failed` when it could not be read.
 */
export type TimesLookup = 'idle' | 'pending' | 'ready' | 'failed';

export interface OfferedOption {
  optionId: string;
  slot: BookingSlot;
  label: string;
}

export interface BookingSessionOptions {
  /**
   * In a meeting nothing is moved, and a held or booked time does not end the conversation. A time is
   * booked straight away only in `book` mode, and only for a person who confirmed their own address in
   * this conversation or is a verified inside person; everything else is held (D113, PANT-3416).
   */
  inMeeting?: boolean;
  onSignal?(signal: 'booked' | 'ask_again'): void;
  adapter: BookingAdapter;
  store: BookingStore;
  /** First handoff to the operator, after persistence. Approval retries do not go through this session. */
  onRequested?(request: StoredBooking): void;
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
  /** Delivers a one-use booking link. Without it, and outside `book` mode, no link is offered. */
  linkSender?: LinkSender;
  /**
   * The calendar policy's leak guard for a link about to be sent (S13.5): returns the link, or the recipient's
   * own tier page in place of a higher tier's. Absent: no policy applies.
   */
  guardLink?(url: string): string;
  /**
   * The calendar policy's say over the provider's free times (S13.6): hard blocks, approval-only windows,
   * working hours and busy times across the listed calendars. Absent: every free time the provider lists may be
   * offered, inside ordinary working hours when the provider knows none (`everyHour`).
   */
  allowSlots?(slots: readonly BookingSlot[], signal: AbortSignal): Promise<BookingSlot[]>;
}

export interface BookingSession {
  /** Loads up to 3 free slots for the configured event type and window. */
  refreshOffers(signal: AbortSignal, maxCount?: number): Promise<readonly OfferedOption[]>;
  /** What the caller just said, before the model reads it: their yes or no to an address read back to them. */
  heard(line: string): void;
  /** Currently offered option IDs for the conversation engine's `allowedOptions` hook. */
  allowedOptions(): readonly string[];
  /** Currently offered options (for inspection/tests). */
  offered(): readonly OfferedOption[];
  /** Where the lookup of free times stands. */
  lookup(): TimesLookup;
  /** Waits at most `ms` for a lookup still under way, so a turn can carry the times when they come in time. */
  settle(ms: number): Promise<void>;
  /** Context parts for the model: only free option IDs and times, never busy events or other callers. */
  contextParts(): readonly ContentPart[];
  /** Wraps an `OutputGuard` to block any model reply that mentions a time not in the offered list. */
  wrapGuard(base: OutputGuard): OutputGuard;
  onBookingReschedule(optionId: string): Promise<{ say: string; end?: boolean }>;
  /** Handles a valid `select` action from the conversation engine. */
  onSelect(optionId: string, state: Readonly<ConversationState>): Promise<{ say: string; end?: boolean }>;
  /** The offered option meant by an id that is not one, from the id's own words or the reply it came with. */
  meant(optionId: string, say: string): string | undefined;
  /** Says the times on offer again, for a choice that is not among them. Undefined when nothing is on offer. */
  offerAgain(): string | undefined;
  /** Handles a valid `send_link` action: one one-use link per call, to the confirmed address only. */
  onSendLink(state: Readonly<ConversationState>): Promise<{ say: string }>;
}

/** What the caller asked for while something about their address is still open. */
type Pending = { kind: 'select'; optionId: string } | { kind: 'link' };

const MAX_INITIAL_OFFERS = 3;
const MAX_RETRY_OFFERS = 2;
/** When the caller names a day or part of a day, at most this many exact times that fit are said (PANT-3423). */
const MAX_ASKED_OFFERS = 2;
/** The most times held or booked in one meeting: enough for a few people, no way to fill a calendar. */
const MAX_BOOKINGS = 3;
/** Words that ask for a further booking after one is made. A day or a clock time asks for one as well. */
const ASKS_FOR_MORE =
  /\b(?:another|second|separate|different|also|one more|book|booking|schedule|set (?:up|something)|meeting|meet|appointment|slot)\b/i;
/** An option id a reply says aloud, with the word that joins it to its time ("slot-1 on Tuesday"). */
const SAID_ID = /\bslot-\d+\b(?:\s*:|\s+(?:on|is|for|at)\b)?\s*/gi;
const DEFAULT_NOTICE_HOURS = 4;
/** How often the caller is asked for an address. After that the time is held without one, for the operator. */
const MAX_EMAIL_ASKS = 2;

/** Said in place of a reply that claims no calendar access while the free times are still being looked up. */
export const CHECKING_LINE = 'Let me check the calendar for open times.';
/** A reply that says the calendar or its times cannot be seen. */
const SAYS_NO_CALENDAR =
  /\b(?:can ?not|can'?t|unable to|don'?t have|do not have|have no|no access)\b[^.?!]*\b(?:calendar|times|availability|schedule)\b/i;

const ASK_EMAIL =
  'What email address should I use for the confirmation? If you have none, just say so and I will pass your request on.';
const ASK_EMAIL_AGAIN =
  'I do not have your email address yet. Please say it once more, slowly, or tell me that you would rather not give one.';

export function createBookingSession(opts: BookingSessionOptions): BookingSession {
  const { adapter, store, settings, contact } = opts;
  const callerZoneKnown = Boolean(opts.callerTimeZone);
  const displayTimeZone = opts.callerTimeZone ?? settings.time_zone;
  const noticeHours = settings.notice_hours ?? DEFAULT_NOTICE_HOURS;
  // A meeting is not over because a time was found: the people in it may have more to say.
  const stays = opts.inMeeting === true;
  const andThen = stays ? ' Is there anything else I can help with?' : '';
  const mayMove =
    !opts.inMeeting &&
    !!adapter.reschedule &&
    !!contact.contactId &&
    (contact.assurance === 'carrier_attested' || contact.assurance === 'verified');
  let availableSlots: BookingSlot[] = [];
  let currentOffers: OfferedOption[] = [];
  let offerSeq = 0;
  /** The time or the link the caller asked for, while something about their address is still open. */
  let pending: Pending | undefined;
  /** A link was minted on this call: the caller gets no second one. */
  let linkTried = false;
  const linkOffered = settings.mode === 'book' && Boolean(settings.event_type) && opts.linkSender !== undefined;
  let emailAsks = 0;
  let askedLast = false;
  let declined = false;
  /** Read back to the caller, who has not answered yet. */
  let readBack: string | undefined;
  let confirmed = opts.confirmedEmail;
  /** The person said yes to their own address read back in this conversation. */
  let confirmedHere = false;
  const refused = new Set<string>();
  /** The times taken in this conversation: never offered in it again. */
  const taken = new Set<number>();
  /** A time was just taken: nothing is offered until somebody asks for a further, separate one. */
  let resting = false;
  let lookup: TimesLookup = 'idle';
  /** Bumped by every lookup, so only the latest one sets the state. */
  let lookupSeq = 0;
  let looking: Promise<unknown> | undefined;
  /** What the caller said while the times were still being looked up: a day or part of a day they want. */
  const wishes: string[] = [];
  /**
   * The offered times (by start) the caller has heard said, and those the reply now going out says (PANT-3423).
   * A reply is heard once the caller speaks again: `heard` moves `saying` into `said`.
   */
  const said = new Set<string>();
  let saying = new Set<string>();
  /** The times the caller heard last, in order, so "the first one" has one meaning (PANT-3880). */
  let lastHeard: readonly string[] = [];
  /** The offered times the caller named exactly in what they just said. */
  let named = new Set<string>();
  /** Whether the caller's words reach this session (`heard`); a session that never hears them checks nothing. */
  let listening = false;

  /** The starts of the offered times that `text` names exactly. */
  function startsIn(text: string): Set<string> {
    return new Set(
      labelsNamed(
        text,
        currentOffers.map((o) => o.label),
      ).map((i) => currentOffers[i]?.slot.start ?? ''),
    );
  }

  /** Which option "the first one" or "the last one" is, when the caller heard several and all are still open. */
  function spokenOrder(): string[] {
    const heard = lastHeard.map((start) => currentOffers.find((o) => o.slot.start === start)?.optionId);
    if (heard.length === 0 || heard.includes(undefined)) return [];
    if (heard.length === 1)
      return [`The caller last heard only ${heard[0]}: "that one" or "the first one" is a clear choice of that time.`];
    return [
      `The caller heard these times in this order: ${heard.join(', ')}. "The first one", "the second one" or "the last one" is a clear choice of that time: select it, without asking again.`,
    ];
  }

  function assignOffers(slots: readonly BookingSlot[]): readonly OfferedOption[] {
    const existingByStart = new Map(currentOffers.map((o) => [o.slot.start, o]));
    currentOffers = slots.map((slot) => {
      const existing = existingByStart.get(slot.start);
      if (existing) return existing;
      offerSeq += 1;
      return {
        optionId: `slot-${offerSeq}`,
        slot,
        label: formatSlotTime(slot.start, displayTimeZone),
      };
    });
    return currentOffers;
  }

  function setOffers(slots: readonly BookingSlot[], maxCount: number): readonly OfferedOption[] {
    availableSlots = filterByNotice(slots, opts.now(), noticeHours).filter((s) => !taken.has(Date.parse(s.start)));
    return assignOffers(pickSpreadSlots(availableSlots, displayTimeZone, maxCount));
  }

  async function fetchSlots(signal: AbortSignal): Promise<BookingSlot[]> {
    if (settings.mode === 'off' || !settings.event_type) return [];
    const nowMs = opts.now();
    const fromMs = nowMs + noticeHours * 3_600_000;
    const toMs = nowMs + settings.days_ahead * 86_400_000;
    if (toMs <= fromMs) return [];
    const slots = await adapter.slots(
      {
        eventTypeId: settings.event_type,
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        timeZone: displayTimeZone,
      },
      signal,
    );
    const allowed =
      opts.allowSlots !== undefined
        ? await opts.allowSlots(slots, signal)
        : adapter.everyHour
          ? withinWorkingHours(slots, settings.time_zone)
          : slots;
    return notHeld(allowed);
  }

  /**
   * Leaves out every time another request already holds while it waits for the operator's yes (PANT-3423). It
   * comes back once that request is refused or expires, or its time has passed.
   */
  async function notHeld(slots: readonly BookingSlot[]): Promise<BookingSlot[]> {
    const held = await store.heldTimes(new Date(opts.now()).toISOString());
    if (held.length === 0) return [...slots];
    const spans = held.map((h) => {
      const start = Date.parse(h.start);
      return { start, end: h.end === null ? start + 1 : Date.parse(h.end) };
    });
    return slots.filter((slot) => {
      const start = Date.parse(slot.start);
      const end = slot.end === undefined ? start + 1 : Date.parse(slot.end);
      return !spans.some((span) => start < span.end && span.start < end);
    });
  }

  /**
   * The chosen time is dealt with: nothing is offered or open any more. A call gets one time; the people in a
   * meeting may ask for a further one, for themselves or for somebody else (PANT-3305).
   */
  function settled(slot: BookingSlot): void {
    taken.add(Date.parse(slot.start));
    currentOffers = [];
    pending = undefined;
    resting = stays && taken.size < MAX_BOOKINGS;
    availableSlots = resting ? availableSlots.filter((s) => !taken.has(Date.parse(s.start))) : [];
    emailAsks = 0;
    declined = false;
  }

  /** The address to book with, undefined when there is none to be had, or what to say to get it. */
  function settleEmail(wanted: Pending, noted: string | undefined): { say: string } | { address?: string } {
    const address = noted === undefined ? undefined : emailFrom(noted);
    const usable = address !== undefined && !refused.has(address) ? address : undefined;
    if (confirmed !== undefined && (usable === undefined || usable === confirmed)) return { address: confirmed };
    pending = wanted;
    if (usable !== undefined) {
      const again = readBack === usable;
      if (again) opts.onSignal?.('ask_again');
      readBack = usable;
      return { say: formatEmailReadback(usable, again) };
    }
    if (declined || emailAsks >= MAX_EMAIL_ASKS) return {};
    emailAsks += 1;
    if (emailAsks > 1) opts.onSignal?.('ask_again');
    askedLast = true;
    return { say: emailAsks === 1 ? ASK_EMAIL : ASK_EMAIL_AGAIN };
  }

  return {
    async refreshOffers(signal: AbortSignal, maxCount = MAX_INITIAL_OFFERS): Promise<readonly OfferedOption[]> {
      lookupSeq += 1;
      const seq = lookupSeq;
      lookup = 'pending';
      let slots: BookingSlot[];
      try {
        const fetching = fetchSlots(signal);
        looking = fetching;
        slots = await fetching;
      } catch (error) {
        if (seq === lookupSeq) lookup = 'failed';
        throw error;
      }
      if (seq === lookupSeq) lookup = 'ready';
      const offers = setOffers(slots, maxCount);
      // A wish said before the times came in is followed now, the latest one first.
      for (const wish of wishes.splice(0).reverse()) {
        const asked = pickAskedSlots(
          wish,
          availableSlots,
          [],
          opts.now(),
          displayTimeZone,
          Math.min(maxCount, MAX_ASKED_OFFERS),
        );
        if (asked) return assignOffers(asked);
      }
      return offers;
    },

    heard(line: string): void {
      // The reply before this line was heard; this line may name one of the times it said.
      listening = true;
      for (const start of saying) said.add(start);
      if (saying.size > 0) lastHeard = [...saying];
      saying = new Set();
      named = startsIn(line);
      if (askedLast) declined = givesNone(line);
      askedLast = false;
      if (readBack !== undefined) {
        const answer = yesOrNo(line);
        if (answer === undefined) return;
        if (answer === 'yes') {
          confirmed = readBack;
          confirmedHere = true;
        } else refused.add(readBack);
        readBack = undefined;
        return;
      }
      if (lookup === 'pending' && availableSlots.length === 0) {
        wishes.push(line);
        return;
      }
      // A caller who names one of the offered times exactly keeps the offers as they are, so it can be taken.
      if (availableSlots.length > 0 && named.size === 0) {
        const asked = pickAskedSlots(
          line,
          availableSlots,
          currentOffers.map((o) => o.slot),
          opts.now(),
          displayTimeZone,
          MAX_ASKED_OFFERS,
        );
        if (asked) assignOffers(asked);
        else if (resting && ASKS_FOR_MORE.test(line)) {
          assignOffers(pickSpreadSlots(availableSlots, displayTimeZone, MAX_INITIAL_OFFERS));
        }
        if (currentOffers.length > 0) resting = false;
      }
    },

    allowedOptions(): readonly string[] {
      return currentOffers.map((o) => o.optionId);
    },

    offered(): readonly OfferedOption[] {
      return currentOffers;
    },

    lookup(): TimesLookup {
      return lookup;
    },

    async settle(ms: number): Promise<void> {
      if (lookup !== 'pending' || looking === undefined) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        looking.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]);
      clearTimeout(timer);
    },

    contextParts(): readonly ContentPart[] {
      if (settings.mode === 'off') return [];
      if (currentOffers.length === 0) {
        // Nothing is offered after a time was taken, until somebody asks for a further one: no notice then.
        if (taken.size > 0 || resting) return [];
        if (lookup === 'pending')
          return [
            systemNotice(
              `${CHECKING_TIMES}. Ask your next required question, or say that you are checking the calendar. Never say that you cannot see the calendar or its times.`,
            ),
          ];
        if (lookup === 'failed')
          return [systemNotice(`${NO_CALENDAR}. Say that you cannot see free times right now and take a message.`)];
        if (lookup === 'ready' && availableSlots.length === 0)
          return [systemNotice(`${NO_FREE_TIMES} in the coming days. Say so and take a message.`)];
        return [];
      }
      const lines = currentOffers.map(
        (o) => `- ${o.optionId}: ${o.label}${dayWord(o.slot.start, opts.now(), displayTimeZone)}`,
      );
      const tzNote = callerZoneKnown
        ? `Times are in the caller's time zone, ${spokenZone(displayTimeZone)}.`
        : `Name the time zone once, when you first offer a time: ${spokenZone(displayTimeZone)}.`;
      return [
        systemNotice(
          [
            `${FREE_TIMES} (offer only these; never invent or state any other time, and never discuss anything else on the calendar). Offer them only when the caller wants a meeting or asks something a meeting answers, never for a message, a lost or forgotten item or a question you can answer yourself:`,
            ...lines,
            tzNote,
            ...(taken.size > 0
              ? [
                  'A time was already arranged in this conversation and stays as it is. These times are for a further, separate booking only, and only if somebody asks for one. First find out who it is for and, unless it is the same person, their name and email address; write both facts anew.',
                ]
              : []),
            'When the caller names a day or part of a day instead of one of these exact times, say up to two of these times that fit, with the day, and let them choose. Never take a time they have not heard.',
            `When the caller chooses one of these exact times for a new booking, respond with action { "type": "select", "optionId": "<id>" } in that same reply, also when you still want to ask something: the system asks for what is missing. Copy the id exactly as it stands before the colon; it is for the action only and is never said.`,
            'Never say that a time is booked, set or locked in: only the system says that, after your select.',
            ...(mayMove
              ? [
                  'For a request to move the caller’s own existing appointment, offer these free times and use {"type":"booking_reschedule","optionId":"<id>"} only after they choose. Never select a new booking for a move. Never act on another person’s appointment.',
                ]
              : ['You cannot move appointments here. Take a message instead.']),
            ...(linkOffered && !linkTried
              ? [
                  'If the caller would rather choose a time themselves, respond with action { "type": "send_link" }. The system then sends a one-use booking link to an email address the caller confirms. Never say, spell or invent a link yourself.',
                ]
              : []),
            ...spokenOrder(),
            'Write their email address in the fact "email" when they say it, corrected when they correct it.',
            ...(pending?.kind === 'select'
              ? [
                  `The caller has chosen ${pending.optionId}. Unless they now want another time or none, respond again with action { "type": "select", "optionId": "${pending.optionId}" }, also when they only gave or confirmed their email address, or said they have none.`,
                ]
              : []),
            ...(pending?.kind === 'link'
              ? [
                  'The caller has asked for a booking link. Unless they now want one of the times or no link, respond again with action { "type": "send_link" }, also when they only gave or confirmed their email address, or said they have none.',
                ]
              : []),
          ].join('\n'),
        ),
      ];
    },

    wrapGuard(base: OutputGuard): OutputGuard {
      return (event, ctx) => {
        const baseResult = base(event, ctx);
        const checking = lookup === 'pending' && taken.size === 0;
        if (currentOffers.length === 0 && !checking) return baseResult;
        if ('verdict' in baseResult && baseResult.verdict !== 'allow') return baseResult;
        const reply: ReplyEvent = 'verdict' in baseResult ? event : baseResult;
        if (reply.type !== 'reply') return baseResult;
        const written = reply.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
        // An option id is for the action, never for the caller's ears (PANT-3880).
        const text = written.replace(SAID_ID, '');
        if (currentOffers.length === 0) {
          // The lookup has not answered yet: the calendar is not out of reach, only slow (PANT-3418).
          if (!SAYS_NO_CALENDAR.test(text)) return baseResult;
          return {
            type: 'reply',
            reply: {
              sessionId: reply.reply.sessionId,
              parts: [{ type: 'text', text: CHECKING_LINE, origin: 'system_notice' }],
            },
          };
        }
        const labels = currentOffers.map((o) => o.label);
        saying = startsIn(text);
        if (mentionsUnofferedTime(text, labels)) {
          const replacement = formatOfferLine(
            currentOffers.map((o) => o.slot),
            displayTimeZone,
          );
          saying = new Set(currentOffers.slice(0, 3).map((o) => o.slot.start));
          return {
            type: 'reply',
            reply: {
              sessionId: reply.reply.sessionId,
              parts: [{ type: 'text', text: replacement, origin: 'system_notice' }],
            },
          };
        }
        if (text !== written) {
          const parts = [{ type: 'text' as const, text, origin: 'system_notice' as const }];
          return { type: 'reply', reply: { sessionId: reply.reply.sessionId, parts } };
        }
        return baseResult;
      };
    },

    async onBookingReschedule(optionId) {
      const unavailable = { say: 'I cannot move that appointment. I can take a message instead.', end: false };
      const slot = currentOffers.find((o) => o.optionId === optionId)?.slot;
      if (
        !mayMove ||
        !slot ||
        slot.eventTypeId !== settings.event_type ||
        settings.mode === 'off' ||
        Date.parse(slot.start) <= opts.now() ||
        !filterByNotice([slot], opts.now(), noticeHours).length
      )
        return unavailable;
      const original = await store.upcoming(contact.contactId, slot.eventTypeId, opts.now());
      if (!original?.providerBookingId || Date.parse(original.slotStart) === Date.parse(slot.start)) return unavailable;
      // Queue the same typed request in either mode so an approval can never create a second event.
      const request = await store.create({
        state: 'requested',
        contactId: contact.contactId,
        eventTypeId: slot.eventTypeId,
        move: { id: original.id, from: original.slotStart },
        slotStart: slot.start,
        slotEnd: slot.end,
        attendeeName: original.attendeeName,
        attendeeEmail: original.attendeeEmail ?? undefined,
        attendeeTimeZone: original.attendeeTimeZone,
        note: `Move booking ${original.id} from ${original.slotStart}`,
        now: new Date(opts.now()).toISOString(),
      });
      currentOffers = [];
      availableSlots = [];
      if (settings.mode === 'book' && settings.reschedule_mode === 'book') {
        const service = createBookingService(store, adapter, {
          time_zone: settings.time_zone,
          meet_link: true,
          now: opts.now,
        });
        const result = await service.approve(request.id);
        if (result.ok) {
          opts.onSignal?.('booked');
          return {
            say: formatBookedLine(result.booking.slotStart, displayTimeZone).replace(
              'You are booked',
              'Your appointment has been moved',
            ),
            end: true,
          };
        }
        const remaining = await store.get(request.id);
        if (remaining?.state !== 'requested')
          return { say: 'I could not confirm the move. Please check with the operator.', end: true };
      }
      opts.onRequested?.(request);
      return {
        say: formatHeldLine(slot.start, displayTimeZone).replace('I have requested', 'I have requested a move to'),
        end: true,
      };
    },

    meant(optionId, say) {
      const labels = currentOffers.map((o) => o.label);
      const byId = labelMeant(optionId, labels);
      const spoken = labelsNamed(say, labels);
      const bySay = spoken.length === 1 ? spoken[0] : undefined;
      if (byId !== undefined && bySay !== undefined && byId !== bySay) return undefined;
      const index = byId ?? bySay;
      return index === undefined ? undefined : currentOffers[index]?.optionId;
    },

    offerAgain() {
      if (currentOffers.length === 0) return undefined;
      const slots = currentOffers.slice(0, 3).map((o) => o.slot);
      saying = new Set(slots.map((s) => s.start));
      return formatOfferLine(slots, displayTimeZone);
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
                )
              : 'That option is not available. I can take a message instead.',
          end: false,
        };
      }

      // A time is taken only once the caller has heard it, or named it themselves (PANT-3423). When several
      // times fit what they asked, they hear two and choose; a single one is said with the next question.
      let sayFirst = '';
      if (listening && !said.has(chosen.slot.start) && !named.has(chosen.slot.start)) {
        const others = currentOffers.filter((o) => o !== chosen);
        if (others.length > 0) {
          const two = [chosen, ...others]
            .slice(0, MAX_ASKED_OFFERS)
            .sort((a, b) => Date.parse(a.slot.start) - Date.parse(b.slot.start));
          saying = new Set(two.map((o) => o.slot.start));
          return {
            say: formatChoiceLine(
              two.map((o) => o.slot),
              displayTimeZone,
            ),
            end: false,
          };
        }
        sayFirst = `${formatShortSlot(chosen.slot.start, displayTimeZone)}. `;
        saying = new Set([chosen.slot.start]);
      } else {
        said.add(chosen.slot.start); // Agreed: the next turns' select of it (after the address) goes through.
      }

      const email = settleEmail({ kind: 'select', optionId: chosen.optionId }, state.facts.email);
      if ('say' in email) return { say: `${sayFirst}${email.say}`, end: false };

      // Never the internal contactId (ct_...) as a phone number; only the channel-attested number.
      const record: Omit<NewBookingRecord, 'state'> = {
        contactId: contact.contactId,
        eventTypeId: chosen.slot.eventTypeId,
        slotStart: chosen.slot.start,
        slotEnd: chosen.slot.end,
        attendeeName: state.facts.name?.trim() || state.facts.caller_name?.trim() || 'Caller',
        attendeeEmail: email.address,
        attendeePhone: opts.attestedPhone,
        attendeeTimeZone: displayTimeZone,
        note: state.facts.reason?.trim() || state.facts.topic?.trim() || undefined,
        now: new Date(opts.now()).toISOString(),
      };
      const held = { say: `${formatHeldLine(chosen.slot.start, displayTimeZone)}${andThen}`, end: !stays };

      // Held for the operator: in `hold` mode, over the daily limit, and without an address to book with.
      // In a meeting several people may speak: only someone who confirmed their own address here, or a
      // verified inside person, gets a booking straight away (D113); anyone else's time is held.
      const today = new Date(opts.now()).toISOString().slice(0, 10);
      const effectiveDailyLimit =
        adapter.dailyLimit !== undefined ? Math.min(settings.daily_limit, adapter.dailyLimit) : settings.daily_limit;
      const meetingMayBook = !stays || confirmedHere || contact.assurance === 'verified';
      if (
        settings.mode === 'hold' ||
        !meetingMayBook ||
        email.address === undefined ||
        (await store.countBookedOnDay(today)) >= effectiveDailyLimit
      ) {
        const request = await store.create({ ...record, state: 'requested' });
        opts.onRequested?.(request);
        settled(chosen.slot);
        return held;
      }

      // Written down before the provider is asked, so a booking made there is never without a record here.
      const { id } = await store.create({ ...record, state: 'booking' });
      try {
        const request: BookingRequest = {
          slot: chosen.slot,
          attendee: {
            name: record.attendeeName,
            email: email.address,
            ...(record.attendeePhone ? { phone: record.attendeePhone } : {}),
            timeZone: displayTimeZone,
          },
          ...(record.note ? { note: record.note } : {}),
          ...(settings.meet_link === undefined ? {} : { meetingLink: settings.meet_link }),
          reference: id,
        };
        const booked = await store.outgoing(
          'book',
          request,
          { contactIds: [contact.contactId], emails: [email.address] },
          (permit) => adapter.book(request, AbortSignal.timeout(10_000), permit),
        );
        // The video link is kept with the booking so the app shows it (PANT-3416).
        await store.finishBooking(id, booked.bookingId, undefined, booked.meetingUrl);
        opts.onSignal?.('booked');
        settled(chosen.slot);
        return { say: `${formatBookedLine(booked.start, displayTimeZone)}${andThen}`, end: !stays };
      } catch (error) {
        if (error instanceof BookingError && error.reason === 'slot_taken') {
          await store.dropClaim(id);
          pending = undefined;
          const fresh = await fetchSlots(AbortSignal.timeout(10_000));
          const alternatives = fresh.filter(
            (s) => new Date(s.start).getTime() !== new Date(chosen.slot.start).getTime(),
          );
          const offered = setOffers(alternatives, MAX_RETRY_OFFERS);
          return {
            say: formatSlotTakenLine(
              offered.map((o) => o.slot),
              displayTimeZone,
            ),
            end: offered.length === 0,
          };
        }
        // The caller has done their part: the operator gets it as a request. When the provider may have
        // booked it all the same, the record stays in `booking`, which says so.
        if (!mayBeBooked(error)) {
          await store.releaseBookingClaim(id);
          const request = await store.get(id);
          if (request?.state === 'requested') opts.onRequested?.(request);
        }
        settled(chosen.slot);
        return held;
      }
    },
    async onSendLink(state: Readonly<ConversationState>): Promise<{ say: string }> {
      if (linkTried) return { say: LINK_ALREADY_SENT };
      const sender = opts.linkSender;
      if (!linkOffered || sender === undefined || settings.event_type === undefined) {
        pending = undefined;
        return { say: LINK_UNAVAILABLE };
      }

      // The same read-back as for a chosen time: only an address the caller said yes to.
      const email = settleEmail({ kind: 'link' }, state.facts.email);
      if ('say' in email) return { say: email.say };
      pending = undefined;
      if (email.address === undefined) return { say: LINK_NEEDS_EMAIL };
      linkTried = true;

      const nowIso = new Date(opts.now()).toISOString();
      let link: { url: string; expiresAt?: string };
      try {
        const minted = await adapter.link(
          {
            eventType: settings.event_type,
            expiresAt: new Date(opts.now() + LINK_VALID_HOURS * 3_600_000).toISOString(),
          },
          AbortSignal.timeout(10_000),
        );
        // The provider's answer is data: only a well-formed one-use link goes out.
        link = BookingLinkSchema.parse(minted);
        // A provider that hands back a static page of a higher tier gets it replaced (S13.5).
        const guarded = opts.guardLink?.(link.url) ?? link.url;
        if (guarded !== link.url) link = { ...link, url: BookingLinkSchema.shape.url.parse(guarded) };
      } catch {
        return { say: LINK_UNAVAILABLE };
      }

      const name = state.facts.name?.trim() || state.facts.caller_name?.trim() || 'Caller';
      let delivered = true;
      try {
        const message = {
          to: email.address,
          url: link.url,
          name,
          ...(link.expiresAt ? { expiresAt: link.expiresAt } : {}),
        };
        await store.outgoing('link', message, { contactIds: [contact.contactId], emails: [email.address] }, (permit) =>
          sender.send(message, AbortSignal.timeout(10_000), permit),
        );
      } catch {
        delivered = false;
      }
      // The operator sees every link on a booking row; one not delivered they can send themselves.
      await store.create({
        contactId: contact.contactId,
        eventTypeId: settings.event_type,
        slotStart: nowIso,
        state: delivered ? 'link_sent' : 'link_failed',
        attendeeName: name,
        attendeeEmail: email.address,
        attendeePhone: opts.attestedPhone,
        attendeeTimeZone: displayTimeZone,
        note: state.facts.reason?.trim() || state.facts.topic?.trim() || undefined,
        linkUrl: link.url,
        ...(link.expiresAt ? { linkExpiresAt: link.expiresAt } : {}),
        now: nowIso,
      });
      return { say: delivered ? LINK_SENT : LINK_NOT_SENT };
    },
  };
}
