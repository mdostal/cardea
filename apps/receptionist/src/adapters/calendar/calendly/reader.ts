// `calendar.calendly`: reads the operator's Calendly scheduled events, live and read-only (d4-calendar-calendly).
//
// Each read asks for the whole window, page by page. A page that fails after the first returns what was
// collected with `complete: false`, so nothing missing is taken for cancelled. Invitees are fetched only
// for active events not yet cached in memory, four at a time, to stay within the free-plan 50 req/min limit.
import type { Secret } from '@cardea/conversation';
import type { z } from 'zod';
import {
  type CalendarEvent,
  type CalendarListResult,
  CalendarReadError,
  type CalendarReader,
  type CalendarWindow,
} from '../../../contracts/calendar.js';
import { DEFAULT_FETCH_TIMEOUT_MS, DEFAULT_MAX_BYTES, type FetchLike } from '../ics-feed/fetch.js';
import {
  type CalendlyEvent,
  CalendlyEventSchema,
  CalendlyEventsPageSchema,
  CalendlyInviteesPageSchema,
  CalendlyUserSchema,
  eventOf,
  inviteeEmailsOf,
  uuidOf,
} from './events.js';
import { CALENDLY_API_BASE_URL, CALENDLY_REQUIRED_SCOPES, type CalendlyScope } from './settings.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_INVITEE_PAGES = 10;
const INVITEE_CONCURRENCY = 4;
const ERROR_BODY_MAX_BYTES = 16 * 1024;

export interface CalendlyLimits {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: FetchLike;
}

export interface CalendlyReaderOptions extends CalendlyLimits {
  token(): Promise<Secret | undefined>;
  baseUrl?: string;
}

/**
 * Thrown when Calendly returns 403 naming `required_scopes`.
 * Carries only allowlisted scope names, never raw provider text or secrets.
 */
export class CalendlyScopeError extends CalendarReadError {
  readonly missingScopes: readonly CalendlyScope[];

  constructor(missingScopes: readonly CalendlyScope[]) {
    super('unauthorised');
    this.name = 'CalendlyScopeError';
    this.missingScopes = Object.freeze([...missingScopes]);
    this.message = `Calendar server refused the account: missing scope ${missingScopes.join(', ')}.`;
  }
}

const KNOWN_SCOPES = new Set<string>(CALENDLY_REQUIRED_SCOPES);

function isKnownScope(value: unknown): value is CalendlyScope {
  return typeof value === 'string' && KNOWN_SCOPES.has(value);
}

/** Extracts only allowlisted missing scope names from a 403 JSON body; never echoes arbitrary text. */
function extractMissingScopes(bodyText: string): CalendlyScope[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const obj = parsed as Record<string, unknown>;
  const found = new Set<CalendlyScope>();

  if (Array.isArray(obj.required_scopes)) {
    for (const scope of obj.required_scopes) {
      if (isKnownScope(scope)) found.add(scope);
    }
  }
  if (Array.isArray(obj.details)) {
    for (const detail of obj.details) {
      if (typeof detail !== 'object' || detail === null) continue;
      const entry = detail as Record<string, unknown>;
      if (entry.parameter === 'required_scopes' && typeof entry.message === 'string') {
        for (const scope of CALENDLY_REQUIRED_SCOPES) {
          if (entry.message.includes(scope)) found.add(scope);
        }
      }
    }
  }
  return [...found];
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  isTimedOut: () => boolean,
  callerSignal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;
  try {
    while (true) {
      let step: { done: boolean; value?: Uint8Array };
      try {
        step = await reader.read();
      } catch {
        if (isTimedOut()) throw new CalendarReadError('timeout');
        if (callerSignal.aborted) throw new CalendarReadError('aborted');
        throw new CalendarReadError('unreachable');
      }
      if (step.done || !step.value) break;
      const chunk = step.value;
      if (totalBytes + chunk.byteLength > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(buffer), truncated };
}

async function fetchCalendlyJson<T>(
  url: URL,
  token: Secret,
  schema: z.ZodType<T>,
  limits: CalendlyLimits,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new CalendarReadError('aborted');

  const timeoutMs = limits.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = limits.maxBytes ?? DEFAULT_MAX_BYTES;
  const fetchFn: FetchLike = limits.fetchImpl ?? globalThis.fetch;

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  signal.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token.reveal()}`,
        },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch {
      if (timedOut) throw new CalendarReadError('timeout');
      if (signal.aborted) throw new CalendarReadError('aborted');
      throw new CalendarReadError('unreachable');
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new CalendarReadError('redirect_blocked');
    }

    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      throw new CalendarReadError('unauthorised');
    }

    if (response.status === 403) {
      const { text } = await readBoundedText(response, ERROR_BODY_MAX_BYTES, () => timedOut, signal);
      const missing = extractMissingScopes(text);
      if (missing.length > 0) throw new CalendlyScopeError(missing);
      throw new CalendarReadError('unauthorised');
    }

    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => {});
      throw new CalendarReadError('provider_error');
    }

    const { text, truncated } = await readBoundedText(response, maxBytes, () => timedOut, signal);
    if (truncated) throw new CalendarReadError('size_cap');

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new CalendarReadError('provider_error');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new CalendarReadError('provider_error');
    return parsed.data;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCallerAbort);
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const run = async () => {
    while (index < items.length) {
      const current = items[index] as T;
      index += 1;
      await worker(current);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
}

export function createCalendlyReader(options: CalendlyReaderOptions): CalendarReader {
  const baseUrl = (options.baseUrl ?? CALENDLY_API_BASE_URL).replace(/\/+$/, '');
  const limits: CalendlyLimits = {
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    fetchImpl: options.fetchImpl,
  };

  let cachedUserUri: string | undefined;
  const inviteesByUid = new Map<string, readonly string[]>();

  const eventsUrl = (userUri: string, window: CalendarWindow, pageToken: string | undefined): URL => {
    const url = new URL(`${baseUrl}/scheduled_events`);
    url.search = new URLSearchParams({
      user: userUri,
      min_start_time: window.from,
      max_start_time: window.to,
      count: String(PAGE_SIZE),
      ...(pageToken === undefined ? {} : { page_token: pageToken }),
    }).toString();
    return url;
  };

  const inviteesUrl = (uid: string, pageToken: string | undefined): URL => {
    const url = new URL(`${baseUrl}/scheduled_events/${encodeURIComponent(uid)}/invitees`);
    if (pageToken !== undefined) {
      url.search = new URLSearchParams({ page_token: pageToken }).toString();
    }
    return url;
  };

  const fetchEventInvitees = async (uid: string, token: Secret, signal: AbortSignal): Promise<string[]> => {
    const emails: string[] = [];
    let next: string | undefined;
    for (let page = 0; page < MAX_INVITEE_PAGES; page += 1) {
      const answer = await fetchCalendlyJson(
        inviteesUrl(uid, next),
        token,
        CalendlyInviteesPageSchema,
        limits,
        signal,
      );
      emails.push(...inviteeEmailsOf(answer.collection));
      next = answer.pagination?.next_page_token ?? undefined;
      if (next === undefined) break;
    }
    return emails;
  };

  return Object.freeze({
    async list(window: CalendarWindow, signal: AbortSignal): Promise<CalendarListResult> {
      const token = await options.token();
      if (token === undefined) throw new CalendarReadError('missing_secret');
      if (signal.aborted) throw new CalendarReadError('aborted');

      if (cachedUserUri === undefined) {
        const me = await fetchCalendlyJson(
          new URL(`${baseUrl}/users/me`),
          token,
          CalendlyUserSchema,
          limits,
          signal,
        );
        cachedUserUri = me.resource.uri;
      }

      const parsedEvents: { raw: CalendlyEvent; uid: string }[] = [];
      let skipped = 0;
      let complete = true;
      let next: string | undefined;

      for (let page = 0; page < MAX_PAGES; page += 1) {
        let answer: z.infer<typeof CalendlyEventsPageSchema>;
        try {
          answer = await fetchCalendlyJson(
            eventsUrl(cachedUserUri, window, next),
            token,
            CalendlyEventsPageSchema,
            limits,
            signal,
          );
        } catch (error) {
          if (page === 0 || signal.aborted || !(error instanceof CalendarReadError)) throw error;
          complete = false;
          break;
        }
        for (const item of answer.collection) {
          const parsed = CalendlyEventSchema.safeParse(item);
          if (!parsed.success) {
            skipped += 1;
            continue;
          }
          const uid = uuidOf(parsed.data.uri);
          if (uid === undefined) {
            skipped += 1;
            continue;
          }
          parsedEvents.push({ raw: parsed.data, uid });
        }
        next = answer.pagination?.next_page_token ?? undefined;
        if (next === undefined) break;
        if (page === MAX_PAGES - 1) complete = false;
      }

      // Fetch invitees only for active events not yet cached in memory, four at a time.
      const toFetch = parsedEvents
        .filter(({ raw, uid }) => raw.status === 'active' && !inviteesByUid.has(uid))
        .map(({ uid }) => uid);

      await runWithConcurrency(toFetch, INVITEE_CONCURRENCY, async (uid) => {
        try {
          const emails = await fetchEventInvitees(uid, token, signal);
          inviteesByUid.set(uid, emails);
        } catch (error) {
          if (signal.aborted || !(error instanceof CalendarReadError)) throw error;
          if (error instanceof CalendlyScopeError) throw error;
          complete = false;
        }
      });

      // Keep the in-memory invitee cache bounded to the current window when the read was complete.
      if (complete) {
        const activeUids = new Set(parsedEvents.filter(({ raw }) => raw.status === 'active').map(({ uid }) => uid));
        for (const cachedUid of inviteesByUid.keys()) {
          if (!activeUids.has(cachedUid)) inviteesByUid.delete(cachedUid);
        }
      }

      const events: CalendarEvent[] = [];
      for (const { raw, uid } of parsedEvents) {
        const mapped = eventOf(raw, inviteesByUid.get(uid) ?? []);
        if (mapped === 'skipped') skipped += 1;
        else events.push(mapped);
      }

      return { events, complete: complete && skipped === 0, skipped };
    },
  } satisfies CalendarReader);
}
