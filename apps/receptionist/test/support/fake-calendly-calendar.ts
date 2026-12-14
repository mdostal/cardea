// In-process fake Calendly API v2 provider for `calendar.calendly` tests (d4-calendar-calendly).
// Uses no network and only placeholder names, example domains and fictional numbers.
import type { FetchLike } from '../../src/adapters/calendar/ics-feed/fetch.js';

export interface FakeCalendlyLocation {
  type?: string;
  location?: string | null;
  join_url?: string | null;
  status?: string | null;
}

export interface FakeCalendlyEvent {
  uri: string;
  name: string;
  status: 'active' | 'canceled';
  start_time: string;
  end_time: string;
  location?: FakeCalendlyLocation | null;
  event_memberships?: { user_email?: string }[];
  meeting_notes_plain?: string | null;
  notes?: string | null;
}

export interface FakeCalendlyInvitee {
  email: string;
  name?: string;
  status?: string;
}

export interface FakeAnswer {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

export interface FakeCalendlyRequest {
  path: string;
  search: string;
  at: number;
}

export interface FakeCalendly {
  token: string;
  userUri: string;
  events: FakeCalendlyEvent[];
  invitees: Map<string, FakeCalendlyInvitee[]>;
  pageSize: number;
  pageAnswers: (FakeAnswer | undefined)[];
  meAnswers: (FakeAnswer | undefined)[];
  inviteeAnswers: (FakeAnswer | undefined)[];
  missingScopes: string[];
  delayMs: number;
  now: () => number;
  requests: FakeCalendlyRequest[];
  maxInFlight: number;
  fetchImpl: FetchLike;
  resetRequests(): void;
  close(): Promise<void>;
}

export function calendlyEvent(
  uuid: string,
  startIso: string,
  overrides: Partial<FakeCalendlyEvent> = {},
): FakeCalendlyEvent {
  const start = new Date(startIso);
  const end = new Date(start.getTime() + 30 * 60_000);
  return {
    uri: `https://api.calendly.com/scheduled_events/${uuid}`,
    name: `Meeting ${uuid}`,
    status: 'active',
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    event_memberships: [{ user_email: 'host@example.com' }],
    meeting_notes_plain: 'Agenda notes.',
    ...overrides,
  };
}

export function fakeCalendly(
  initialEvents: FakeCalendlyEvent[] = [],
  initialInvitees: Record<string, FakeCalendlyInvitee[]> = {},
): FakeCalendly {
  let inFlight = 0;
  let pageCallIndex = 0;

  const state: FakeCalendly = {
    token: 'placeholder-calendly-pat-0001',
    userUri: 'https://api.calendly.com/users/user-example-001',
    events: [...initialEvents],
    invitees: new Map(Object.entries(initialInvitees)),
    pageSize: 100,
    pageAnswers: [],
    meAnswers: [],
    inviteeAnswers: [],
    missingScopes: [],
    delayMs: 0,
    now: () => Date.now(),
    requests: [],
    maxInFlight: 0,
    resetRequests() {
      state.requests.length = 0;
      pageCallIndex = 0;
    },
    async close() {},
    async fetchImpl(input, init) {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      state.requests.push({ path: url.pathname, search: url.search, at: state.now() });
      inFlight += 1;
      if (inFlight > state.maxInFlight) state.maxInFlight = inFlight;

      try {
        if (state.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, state.delayMs));
        }

        const headers = new Headers(init?.headers);
        const auth = headers.get('authorization') ?? '';
        if (auth !== `Bearer ${state.token}`) {
          return new Response(JSON.stringify({ title: 'Unauthenticated' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }

        if (state.missingScopes.length > 0) {
          return new Response(
            JSON.stringify({
              title: 'Permission Denied',
              message: 'Token is missing required scopes.',
              required_scopes: state.missingScopes,
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          );
        }

        if (url.pathname === '/users/me') {
          const override = state.meAnswers.shift();
          if (override) {
            return new Response(override.body, { status: override.status, headers: override.headers });
          }
          return new Response(JSON.stringify({ resource: { uri: state.userUri } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        if (url.pathname === '/scheduled_events') {
          const override = state.pageAnswers[pageCallIndex];
          pageCallIndex += 1;
          if (override) {
            return new Response(override.body, { status: override.status, headers: override.headers });
          }
          const minStart = url.searchParams.get('min_start_time');
          const maxStart = url.searchParams.get('max_start_time');
          const minMs = minStart ? Date.parse(minStart) : -Infinity;
          const maxMs = maxStart ? Date.parse(maxStart) : Infinity;
          const inWindow = state.events.filter((ev) => {
            const t = Date.parse(ev.start_time);
            return t >= minMs && t <= maxMs;
          });
          const token = url.searchParams.get('page_token');
          const offset = token ? Number.parseInt(token, 10) : 0;
          const slice = inWindow.slice(offset, offset + state.pageSize);
          const nextOffset = offset + slice.length;
          const nextPageToken = nextOffset < inWindow.length ? String(nextOffset) : null;
          return new Response(
            JSON.stringify({
              collection: slice,
              pagination: { next_page_token: nextPageToken },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }

        const inviteeMatch = /^\/scheduled_events\/([^/]+)\/invitees$/.exec(url.pathname);
        if (inviteeMatch) {
          const override = state.inviteeAnswers.shift();
          if (override) {
            return new Response(override.body, { status: override.status, headers: override.headers });
          }
          const uuid = decodeURIComponent(inviteeMatch[1] as string);
          const list = state.invitees.get(uuid) ?? [];
          return new Response(JSON.stringify({ collection: list, pagination: { next_page_token: null } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        return new Response(JSON.stringify({ title: 'Not Found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      } finally {
        inFlight -= 1;
      }
    },
  };

  return state;
}
