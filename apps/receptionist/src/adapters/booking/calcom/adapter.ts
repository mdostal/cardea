// `booking.calcom`: Cal.com API v2 booking adapter (d4-booking-contract, D49).
//
// Endpoints:
// - GET /v2/me and GET /v2/schedules/default (the account's time zone and hours, shown in setup)
// - GET /v2/event-types (by the account's own username: without one Cal.com may answer an empty list)
// - GET /v2/slots (cal-api-version: 2024-09-04)
// - POST /v2/bookings (cal-api-version: 2026-02-25)
// - POST /v2/event-types/{id}/private-links (cal-api-version: 2024-09-04)
// - POST /v2/bookings/{uid}/cancel (cal-api-version: 2024-08-13)
// - POST /v2/bookings/{uid}/reschedule (cal-api-version: 2026-02-25; the answer is the new booking)
//
// Cal.com sends the invitation, change and cancellation emails itself. A title cannot be set (the event
// type names the booking); guests go in `guests`, the meeting link comes from the event type's location.
//
// Any 4xx on POST /v2/bookings where the slot is no longer listed in GET /v2/slots is mapped to
// `BookingError('slot_taken')`. No provider error text ever enters `BookingError`.

import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import {
  type BookedAppointment,
  type BookingAccount,
  type BookingAdapter,
  BookingBusyError,
  BookingError,
  type BookingEventType,
  type BookingLink,
  type BookingLinkRequest,
  type BookingRequest,
  type BookingRescheduleRequest,
  type BookingSlot,
  type BookingWindow,
  providerReasonOf,
} from '../../../contracts/booking.js';
import type { SendPermit } from '../../../contracts/outgoing.js';
import { calendarText, handOver } from '../../../outgoing/permit.js';
import {
  type BookingCalcomSettings,
  CALCOM_BOOKINGS_CANCEL_VERSION,
  CALCOM_BOOKINGS_CREATE_VERSION,
  CALCOM_EVENT_TYPES_VERSION,
  CALCOM_PRIVATE_LINKS_VERSION,
  CALCOM_RESCHEDULE_VERSION,
  CALCOM_SCHEDULES_VERSION,
  CALCOM_SLOTS_VERSION,
  parseBookingCalcomBaseUrl,
} from './settings.js';

export interface CalcomBookingLimits {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

export interface CalcomBookingOptions extends CalcomBookingLimits {
  settings: BookingCalcomSettings;
  apiKey(): Promise<Secret | undefined>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1_048_576;

const EventTypesResponseSchema = z.object({
  status: z.string().optional(),
  data: z.array(
    z.object({
      id: z.union([z.number(), z.string()]),
      slug: z.string().min(1),
      title: z.string(),
      price: z.number().optional(),
      lengthInMinutes: z.number().int().positive().optional(),
      length: z.number().int().positive().optional(),
      bookingUrl: z.string().optional(),
    }),
  ),
});

const MeResponseSchema = z.object({
  data: z.object({
    username: z.string().nullish(),
    timeZone: z.string().nullish(),
    organization: z.object({ id: z.number(), isPlatform: z.boolean().optional() }).nullish(),
  }),
});

const ScheduleResponseSchema = z.object({
  data: z
    .object({
      timeZone: z.string().nullish(),
      availability: z.array(z.object({ days: z.array(z.string()), startTime: z.string(), endTime: z.string() })),
    })
    .nullable(),
});

const SlotsResponseSchema = z.object({
  status: z.string().optional(),
  data: z.record(
    z.string(),
    z.array(
      z.object({
        start: z.string().min(1),
        end: z.string().min(1).optional(),
      }),
    ),
  ),
});

const CreateBookingResponseSchema = z.object({
  status: z.string().optional(),
  data: z.object({
    uid: z.string().min(1),
    start: z.string().min(1),
    end: z.string().min(1).optional(),
    status: z.string().optional(),
    location: z.unknown().optional(),
  }),
});

const PrivateLinkResponseSchema = z.object({
  status: z.string().optional(),
  data: z.object({
    bookingUrl: z.string().url(),
    expiresAt: z.string().optional(),
  }),
});

function buildUrl(base: URL, path: string, query?: Record<string, string>): URL {
  const basePath = base.pathname.replace(/\/+$/, '');
  const url = new URL(`${basePath}${path}`, base.origin);
  if (query) url.search = new URLSearchParams(query).toString();
  return url;
}

/** A booking answer (create or reschedule) as a `BookedAppointment`; a location is kept only as an https link. */
function appointmentOf(json: unknown, eventTypeId: string): BookedAppointment {
  const parsed = CreateBookingResponseSchema.safeParse(json);
  if (!parsed.success) throw new BookingError('provider_error');
  const data = parsed.data.data;
  const rawStatus = data.status?.toLowerCase();
  const meetingUrl = typeof data.location === 'string' ? httpsLink(data.location) : undefined;
  return {
    bookingId: data.uid,
    eventTypeId,
    start: isoUtc(data.start),
    ...(data.end ? { end: isoUtc(data.end) } : {}),
    status: rawStatus === 'pending' ? 'pending' : 'confirmed',
    ...(meetingUrl === undefined ? {} : { meetingUrl }),
  };
}

function httpsLink(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.username === '' && url.password === '' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function isoUtc(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new BookingError('provider_error');
  return d.toISOString();
}

export function createCalcomBookingAdapter(options: CalcomBookingOptions): BookingAdapter {
  const { settings, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES } = options;
  const fetchFn = options.fetchImpl ?? fetch;

  async function requireKey(): Promise<Secret> {
    const key = await options.apiKey();
    if (key === undefined || key.reveal().trim() === '') {
      throw new BookingError('missing_secret');
    }
    return key;
  }

  async function requestJson(
    method: 'GET' | 'POST',
    url: URL,
    version: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    if (signal.aborted) throw new BookingError('aborted');
    const key = await requireKey();
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    const combined = AbortSignal.any([signal, timeoutController.signal]);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        authorization: `Bearer ${key.reveal()}`,
        'cal-api-version': version,
      };
      let payload: string | undefined;
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await fetchFn(url, {
        method,
        headers,
        body: payload,
        redirect: 'manual',
        signal: combined,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new BookingError('redirect_blocked');
      }
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new BookingError('size_cap');
      }
      let json: unknown;
      try {
        json = text.length > 0 ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      return { status: res.status, json };
    } catch (error) {
      if (error instanceof BookingError) throw error;
      if (signal.aborted) throw new BookingError('aborted');
      if (timeoutController.signal.aborted) throw new BookingError('timeout');
      throw new BookingError('unreachable');
    } finally {
      clearTimeout(timer);
    }
  }

  function mapStatusError(status: number): never {
    if (status === 401 || status === 403) throw new BookingError('unauthorised');
    if (status === 404) throw new BookingError('not_found');
    if (status >= 400 && status < 500) throw new BookingError('invalid_request');
    throw new BookingError('provider_error');
  }

  /** The account the key belongs to. */
  async function me(signal: AbortSignal) {
    const url = buildUrl(parseBookingCalcomBaseUrl(settings), '/v2/me');
    const { status, json } = await requestJson('GET', url, CALCOM_EVENT_TYPES_VERSION, signal);
    if (status < 200 || status >= 300) mapStatusError(status);
    const parsed = MeResponseSchema.safeParse(json);
    if (!parsed.success) throw new BookingError('provider_error');
    return parsed.data.data;
  }

  const adapter: BookingAdapter = Object.freeze({
    async eventTypes(signal: AbortSignal): Promise<BookingEventType[]> {
      const list = async (query?: Record<string, string>) => {
        const url = buildUrl(parseBookingCalcomBaseUrl(settings), '/v2/event-types', query);
        const { status, json } = await requestJson('GET', url, CALCOM_EVENT_TYPES_VERSION, signal);
        if (status < 200 || status >= 300) mapStatusError(status);
        const parsed = EventTypesResponseSchema.safeParse(json);
        if (!parsed.success) throw new BookingError('provider_error');
        return parsed.data.data;
      };
      let found = await list();
      if (found.length === 0) {
        const { username, organization } = await me(signal);
        const org = organization && organization.isPlatform !== true ? String(organization.id) : undefined;
        if (username) found = await list(org === undefined ? { username } : { username, orgId: org });
      }
      return found
        .filter((item) => !item.price)
        .map((item) => {
          const url = httpsLink(item.bookingUrl);
          return {
            id: String(item.id),
            slug: item.slug,
            title: item.title,
            lengthMinutes: item.lengthInMinutes ?? item.length ?? 30,
            requiresEmail: true,
            ...(url === undefined ? {} : { url }),
          };
        });
    },

    async account(signal: AbortSignal): Promise<BookingAccount> {
      const { timeZone } = await me(signal);
      const url = buildUrl(parseBookingCalcomBaseUrl(settings), '/v2/schedules/default');
      const { status, json } = await requestJson('GET', url, CALCOM_SCHEDULES_VERSION, signal);
      const schedule = status === 200 ? ScheduleResponseSchema.safeParse(json).data?.data : undefined;
      const zone = schedule?.timeZone ?? timeZone;
      return {
        ...(zone ? { timeZone: zone } : {}),
        ...(schedule
          ? { hours: schedule.availability.map((one) => ({ days: one.days, from: one.startTime, to: one.endTime })) }
          : {}),
      };
    },

    async slots(window: BookingWindow, signal: AbortSignal): Promise<BookingSlot[]> {
      const base = parseBookingCalcomBaseUrl(settings);
      const query: Record<string, string> = {
        eventTypeId: window.eventTypeId,
        start: window.from,
        end: window.to,
      };
      if (window.timeZone) query.timeZone = window.timeZone;
      const url = buildUrl(base, '/v2/slots', query);
      const { status, json } = await requestJson('GET', url, CALCOM_SLOTS_VERSION, signal);
      if (status < 200 || status >= 300) mapStatusError(status);
      const parsed = SlotsResponseSchema.safeParse(json);
      if (!parsed.success) throw new BookingError('provider_error');
      const out: BookingSlot[] = [];
      for (const daySlots of Object.values(parsed.data.data)) {
        for (const s of daySlots) {
          out.push({
            eventTypeId: window.eventTypeId,
            start: isoUtc(s.start),
            ...(s.end ? { end: isoUtc(s.end) } : {}),
          });
        }
      }
      out.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
      return out;
    },

    async book(request: BookingRequest, signal: AbortSignal, permit: SendPermit): Promise<BookedAppointment> {
      await handOver(permit, { thread: '', text: calendarText('book', request) });
      const base = parseBookingCalcomBaseUrl(settings);
      const url = buildUrl(base, '/v2/bookings');
      const eventTypeIdNum = Number(request.slot.eventTypeId);
      const body: Record<string, unknown> = {
        start: request.slot.start,
        eventTypeId: Number.isFinite(eventTypeIdNum) ? eventTypeIdNum : request.slot.eventTypeId,
        attendee: {
          name: request.attendee.name,
          timeZone: request.attendee.timeZone,
          ...(request.attendee.email ? { email: request.attendee.email } : {}),
          ...(request.attendee.phone ? { phoneNumber: request.attendee.phone } : {}),
        },
        ...(request.guests?.length ? { guests: request.guests.map((g) => g.email) } : {}),
        ...(request.note ? { bookingFieldsResponses: { notes: request.note } } : {}),
      };
      const { status, json } = await requestJson('POST', url, CALCOM_BOOKINGS_CREATE_VERSION, signal, body);
      if (status >= 400 && status < 500) {
        if (status === 401 || status === 403) throw new BookingError('unauthorised');
        // The provider's own reason goes to the operator only, marked untrusted (S21-03).
        const providerReason = providerReasonOf(json);
        const refused =
          request.onBusy === 'explain'
            ? new BookingBusyError({ blockers: [], ...(providerReason ? { providerReason } : {}) })
            : new BookingError('slot_taken');
        if (status === 409) throw refused;
        // Any 4xx on a slot that is no longer listed is treated as `slot_taken`.
        const slotTime = new Date(request.slot.start).getTime();
        const checkFrom = new Date(slotTime - 60_000).toISOString();
        const checkTo = new Date(slotTime + 60_000).toISOString();
        try {
          const remaining = await adapter.slots(
            { eventTypeId: request.slot.eventTypeId, from: checkFrom, to: checkTo },
            signal,
          );
          const stillListed = remaining.some((s) => new Date(s.start).getTime() === slotTime);
          if (!stillListed) throw refused;
        } catch (checkErr) {
          if (checkErr instanceof BookingError && checkErr.reason === 'slot_taken') throw checkErr;
        }
        mapStatusError(status);
      }
      if (status < 200 || status >= 300) mapStatusError(status);
      return appointmentOf(json, request.slot.eventTypeId);
    },

    async reschedule(
      request: BookingRescheduleRequest,
      signal: AbortSignal,
      permit: SendPermit,
    ): Promise<BookedAppointment> {
      await handOver(permit, { thread: '', text: calendarText('move', request) });
      const base = parseBookingCalcomBaseUrl(settings);
      const url = buildUrl(base, `/v2/bookings/${encodeURIComponent(request.bookingId)}/reschedule`);
      const { status, json } = await requestJson('POST', url, CALCOM_RESCHEDULE_VERSION, signal, {
        start: request.slot.start,
        reschedulingReason: 'Rescheduled by the operator',
      });
      if (status === 409) throw new BookingError('slot_taken');
      if (status < 200 || status >= 300) mapStatusError(status);
      return appointmentOf(json, request.slot.eventTypeId);
    },

    async link(request: BookingLinkRequest, signal: AbortSignal): Promise<BookingLink> {
      const base = parseBookingCalcomBaseUrl(settings);
      const url = buildUrl(base, `/v2/event-types/${encodeURIComponent(request.eventType)}/private-links`);
      const body: Record<string, unknown> = {
        maxUsageCount: 1,
        ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
      };
      const { status, json } = await requestJson('POST', url, CALCOM_PRIVATE_LINKS_VERSION, signal, body);
      if (status < 200 || status >= 300) mapStatusError(status);
      const parsed = PrivateLinkResponseSchema.safeParse(json);
      if (!parsed.success) throw new BookingError('provider_error');
      return {
        url: parsed.data.data.bookingUrl,
        ...(parsed.data.data.expiresAt ? { expiresAt: isoUtc(parsed.data.data.expiresAt) } : {}),
        oneUse: true,
      };
    },

    async cancel(bookingId: string, signal: AbortSignal, permit: SendPermit): Promise<void> {
      await handOver(permit, { thread: '', text: calendarText('cancel', bookingId) });
      const base = parseBookingCalcomBaseUrl(settings);
      const url = buildUrl(base, `/v2/bookings/${encodeURIComponent(bookingId)}/cancel`);
      const { status } = await requestJson('POST', url, CALCOM_BOOKINGS_CANCEL_VERSION, signal, {
        cancellationReason: 'Cancelled by operator',
      });
      if (status < 200 || status >= 300) mapStatusError(status);
    },
  });

  return adapter;
}
