// `booking.calendly`: Calendly API v2 booking adapter (d4-booking-calendly, D49).
//
// Endpoints:
// - GET /users/me (resolves the authenticated user URI)
// - GET /event_types
// - GET /event_type_available_times (window clamped to <= 31 days, start not in the past)
// - POST /invitees (requires confirmed email; `event_type`, `start_time`, `invitee`)
// - POST /scheduling_links (one-use; unused links end after 90 days)
// - POST /scheduled_events/{uuid}/cancellation
//
// Calendly has no reschedule endpoint, so this adapter has no `reschedule`: the booking service cancels
// and sends a new one-use link instead (PANT-2718). Guests go in `event_guests`; a title cannot be set.
//
// No provider error text, URL or secret ever enters `BookingError`.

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
  type BookingSlot,
  type BookingWindow,
  providerReasonOf,
} from '../../../contracts/booking.js';
import type { SendPermit } from '../../../contracts/outgoing.js';
import { calendarText, handOver } from '../../../outgoing/permit.js';
import {
  BOOKING_CALENDLY_DEFAULT_BASE_URL,
  BOOKING_CALENDLY_FREE_DAILY_LIMIT,
  BOOKING_CALENDLY_LINK_TTL_DAYS,
  BOOKING_CALENDLY_MAX_WINDOW_DAYS,
  type BookingCalendlySettings,
} from './settings.js';
import {
  type CalendlyRawEventType,
  CalendlyRawEventTypeSchema,
  type EventTypeSetupCheck,
  slugOf,
  validateCalendlyEventType,
} from './setup.js';

export interface CalendlyBookingLimits {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  now?: () => number;
}

export interface CalendlyBookingOptions extends CalendlyBookingLimits {
  settings: BookingCalendlySettings;
  token(): Promise<Secret | undefined>;
}

export interface CalendlyBookingAdapter extends BookingAdapter {
  /** Checks whether a chosen event type can be used in setup (refuses payments & required questions). */
  checkEventType(eventTypeId: string, signal: AbortSignal): Promise<EventTypeSetupCheck>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1_048_576;
const DAY_MS = 86_400_000;

const UserMeResponseSchema = z.object({
  resource: z.object({
    uri: z.string().min(1),
    timezone: z.string().optional(),
  }),
});

const EventTypesResponseSchema = z.object({
  collection: z.array(CalendlyRawEventTypeSchema),
});

const AvailableTimesResponseSchema = z.object({
  collection: z.array(
    z.object({
      start_time: z.string().min(1),
      status: z.string().optional(),
    }),
  ),
});

const CreateInviteeResponseSchema = z.object({
  resource: z.object({
    uri: z.string().min(1),
    event: z.string().min(1).optional(),
    start_time: z.string().min(1).optional(),
    end_time: z.string().min(1).optional(),
    status: z.string().optional(),
  }),
});

const SchedulingLinkResponseSchema = z.object({
  resource: z.object({
    booking_url: z.string().url(),
  }),
});

function isoUtc(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new BookingError('provider_error');
  return d.toISOString();
}

function extractUuid(uriOrId: string): string {
  const trimmed = uriOrId.replace(/\/+$/, '');
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function normalizeEventTypeUri(baseUrl: string, eventTypeId: string): string {
  if (/^https?:\/\//i.test(eventTypeId)) return eventTypeId;
  return `${baseUrl}/event_types/${encodeURIComponent(eventTypeId)}`;
}

export function createCalendlyBookingAdapter(options: CalendlyBookingOptions): CalendlyBookingAdapter {
  const { settings, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = (options.baseUrl ?? BOOKING_CALENDLY_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const nowFn = options.now ?? (() => Date.now());
  let cachedUserUri: string | undefined;
  let timeZone: string | undefined;

  async function requireToken(): Promise<Secret> {
    const key = await options.token();
    if (key === undefined || key.reveal().trim() === '') {
      throw new BookingError('missing_secret');
    }
    return key;
  }

  async function requestJson(
    method: 'GET' | 'POST',
    url: URL,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    if (signal.aborted) throw new BookingError('aborted');
    const key = await requireToken();
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    const combined = AbortSignal.any([signal, timeoutController.signal]);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        authorization: `Bearer ${key.reveal()}`,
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

  async function resolveUserUri(signal: AbortSignal): Promise<string> {
    if (cachedUserUri !== undefined) return cachedUserUri;
    const { status, json } = await requestJson('GET', new URL(`${baseUrl}/users/me`), signal);
    if (status < 200 || status >= 300) mapStatusError(status);
    const parsed = UserMeResponseSchema.safeParse(json);
    if (!parsed.success) throw new BookingError('provider_error');
    cachedUserUri = parsed.data.resource.uri;
    timeZone = parsed.data.resource.timezone;
    return cachedUserUri;
  }

  async function fetchRawEventTypes(signal: AbortSignal): Promise<CalendlyRawEventType[]> {
    const userUri = await resolveUserUri(signal);
    const url = new URL(`${baseUrl}/event_types`);
    url.search = new URLSearchParams({ user: userUri, active: 'true' }).toString();
    const { status, json } = await requestJson('GET', url, signal);
    if (status < 200 || status >= 300) mapStatusError(status);
    const parsed = EventTypesResponseSchema.safeParse(json);
    if (!parsed.success) throw new BookingError('provider_error');
    return parsed.data.collection;
  }

  const dailyLimit = settings.plan === 'paid' ? undefined : BOOKING_CALENDLY_FREE_DAILY_LIMIT;

  const adapter: CalendlyBookingAdapter = Object.freeze({
    ...(dailyLimit !== undefined ? { dailyLimit } : {}),

    async eventTypes(signal: AbortSignal): Promise<BookingEventType[]> {
      const raw = await fetchRawEventTypes(signal);
      return raw.map((item) => ({
        id: item.uri,
        slug: slugOf(item),
        title: item.name,
        lengthMinutes: item.duration,
        requiresEmail: true,
        ...(item.scheduling_url?.startsWith('https://') ? { url: item.scheduling_url } : {}),
      }));
    },

    async account(signal: AbortSignal): Promise<BookingAccount> {
      await resolveUserUri(signal);
      return timeZone === undefined ? {} : { timeZone };
    },

    async checkEventType(eventTypeId: string, signal: AbortSignal): Promise<EventTypeSetupCheck> {
      const raw = await fetchRawEventTypes(signal);
      const targetUri = normalizeEventTypeUri(baseUrl, eventTypeId);
      const match = raw.find(
        (item) =>
          item.uri === eventTypeId ||
          item.uri === targetUri ||
          extractUuid(item.uri) === eventTypeId ||
          item.slug === eventTypeId,
      );
      if (!match) {
        return { ok: false, reason: 'Event type was not found on this Calendly account.' };
      }
      return validateCalendlyEventType(match);
    },

    async slots(window: BookingWindow, signal: AbortSignal): Promise<BookingSlot[]> {
      const nowMs = nowFn();
      const requestedFromMs = new Date(window.from).getTime();
      const requestedToMs = new Date(window.to).getTime();
      if (Number.isNaN(requestedFromMs) || Number.isNaN(requestedToMs)) {
        throw new BookingError('invalid_request');
      }
      // Calendly requires start_time not in the past and a window of at most 31 days.
      const startMs = Math.max(requestedFromMs, nowMs);
      const endMs = Math.min(requestedToMs, startMs + BOOKING_CALENDLY_MAX_WINDOW_DAYS * DAY_MS);
      if (endMs <= startMs) return [];

      const eventTypeUri = normalizeEventTypeUri(baseUrl, window.eventTypeId);
      const url = new URL(`${baseUrl}/event_type_available_times`);
      url.search = new URLSearchParams({
        event_type: eventTypeUri,
        start_time: new Date(startMs).toISOString(),
        end_time: new Date(endMs).toISOString(),
      }).toString();
      const { status, json } = await requestJson('GET', url, signal);
      if (status < 200 || status >= 300) mapStatusError(status);
      const parsed = AvailableTimesResponseSchema.safeParse(json);
      if (!parsed.success) throw new BookingError('provider_error');
      const out: BookingSlot[] = [];
      for (const item of parsed.data.collection) {
        if (item.status !== undefined && item.status !== 'available') continue;
        out.push({
          eventTypeId: window.eventTypeId,
          start: isoUtc(item.start_time),
        });
      }
      out.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
      return out;
    },

    async book(request: BookingRequest, signal: AbortSignal, permit: SendPermit): Promise<BookedAppointment> {
      await handOver(permit, { thread: '', text: calendarText('book', request) });
      const email = request.attendee.email?.trim();
      if (!email) {
        throw new BookingError('invalid_request');
      }
      const eventTypeUri = normalizeEventTypeUri(baseUrl, request.slot.eventTypeId);
      const url = new URL(`${baseUrl}/invitees`);
      const body = {
        event_type: eventTypeUri,
        start_time: request.slot.start,
        invitee: {
          email,
          name: request.attendee.name,
          timezone: request.attendee.timeZone,
        },
        ...(request.guests?.length ? { event_guests: request.guests.map((g) => g.email) } : {}),
      };
      const { status, json } = await requestJson('POST', url, signal, body);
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
      const parsed = CreateInviteeResponseSchema.safeParse(json);
      if (!parsed.success) throw new BookingError('provider_error');
      const res = parsed.data.resource;
      const bookingId = extractUuid(res.event ?? res.uri);
      const rawStatus = res.status?.toLowerCase();
      return {
        bookingId,
        eventTypeId: request.slot.eventTypeId,
        start: isoUtc(res.start_time ?? request.slot.start),
        ...(res.end_time ? { end: isoUtc(res.end_time) } : {}),
        status: rawStatus === 'pending' ? 'pending' : 'confirmed',
      };
    },

    async link(request: BookingLinkRequest, signal: AbortSignal): Promise<BookingLink> {
      const eventTypeUri = normalizeEventTypeUri(baseUrl, request.eventType);
      const url = new URL(`${baseUrl}/scheduling_links`);
      const body = {
        max_event_count: 1,
        owner: eventTypeUri,
        owner_type: 'EventType',
      };
      const { status, json } = await requestJson('POST', url, signal, body);
      if (status < 200 || status >= 300) mapStatusError(status);
      const parsed = SchedulingLinkResponseSchema.safeParse(json);
      if (!parsed.success) throw new BookingError('provider_error');
      const expiresAt = request.expiresAt ?? new Date(nowFn() + BOOKING_CALENDLY_LINK_TTL_DAYS * DAY_MS).toISOString();
      return {
        url: parsed.data.resource.booking_url,
        expiresAt,
        oneUse: true,
      };
    },

    async cancel(bookingId: string, signal: AbortSignal, permit: SendPermit): Promise<void> {
      await handOver(permit, { thread: '', text: calendarText('cancel', bookingId) });
      const uuid = extractUuid(bookingId);
      const url = new URL(`${baseUrl}/scheduled_events/${encodeURIComponent(uuid)}/cancellation`);
      const { status } = await requestJson('POST', url, signal, {
        reason: 'Cancelled by operator',
      });
      if (status < 200 || status >= 300) mapStatusError(status);
    },
  });

  return adapter;
}
