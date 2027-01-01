// The install's one Google sign-in, by a person in the signed-in browser (s29-google-one-sign-in, PANT-3661). The
// Google client is given once for the whole install; one consent then reads and books for every receptionist the
// person chose, and a removed connection is given up at Google and removed for all. Trust rules:
// - only a browser session that may write, from a page of this listener. Giving the client and removing the
//   connection are the install's, so they need a session that reaches every receptionist; connecting needs each
//   receptionist chosen. It is not an operation, so an API token, the operator token and MCP have no form of it;
// - the client secret and the grant go to the install's secret store and to the stores of the receptionists chosen,
//   and are in no answer, log line or audit row; the code from Google is traded with the PKCE verifier that never
//   left this process (google-consent.ts);
// - the account name comes from Google: it is returned as `untrusted`;
// - connecting changes where events are read and where times are booked, never who may book: every request still
//   waits for the operator's yes.
import { type AdapterDescriptor, Secret, secretKey } from '@cardea/conversation';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  BOOKING_GOOGLE_ACCOUNT_FIELD,
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_CLIENT_FIELD,
  BOOKING_GOOGLE_CLIENT_SECRET,
  BOOKING_GOOGLE_GRANT_FIELD,
  BOOKING_GOOGLE_ID,
  type GoogleBookingSetup,
  isConciergeAccount,
} from '../../adapters/booking/google/index.js';
import {
  googleAccount,
  installGoogle,
  installGoogleKeys,
  removeInstallGrant,
  revokeGoogleGrant,
  storeInstallClient,
  storeInstallGrant,
} from '../../adapters/calendar/google/install.js';
import {
  CALENDAR_GOOGLE_ID,
  GOOGLE_CALENDAR_FIELD,
  GOOGLE_CLIENT_FIELD,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_CONCIERGE_SCOPE,
  isClientId,
} from '../../adapters/calendar/google/settings.js';
import type { GoogleLimits } from '../../adapters/calendar/google/tokens.js';
import {
  MEET_RIGHTS,
  MEET_TRANSCRIPTS,
  type MeetRight,
  meetGrants,
  meetRights,
  removeMeetRights,
  renewMeetClient,
  storeMeetRight,
} from '../../adapters/meeting-transcript/google-meet/index.js';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import { BOOKING_CAPABILITY } from '../../capabilities.js';
import { BookingError } from '../../contracts/booking.js';
import { CALENDAR_GRANT_FIELD, CalendarReadError } from '../../contracts/calendar.js';
import type { HomePath } from '../../home/resolve.js';
import { orderFor } from '../../meetings/joiners.js';
import { slugField } from '../../operations/ops/fields.js';
import type { ChangeBy, OperationServices } from '../../operations/types.js';
import { meetingsOf } from '../../settings/schema.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { heldInMemory } from '../../wizard/booking-event.js';
import { adapterChoiceKey, adapterFieldKey } from '../../wizard/plan.js';
import { CALENDAR_CAPABILITY } from '../../wizard/steps/core.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { type Consents, GOOGLE_ELSEWHERE, returnAddressOf, type StartedConsent } from './google-consent.js';
import { keyValue, signedInPerson } from './person-route.js';
import { cameThroughDoor } from './this-computer.js';

export const GOOGLE_ROUTE = '/api/v1/ui/google';

const CONNECT_MOST = 32;
const ASK_LIMIT_MS = 20_000;

const body = z.union([
  z.strictObject({}),
  /** The install's Google client, given once. */
  z.strictObject({ client_id: z.string().trim().max(200), client_secret: keyValue }),
  /** The receptionists that read and book with the install's Google account. */
  z.strictObject({
    connect: z.array(slugField).min(1).max(CONNECT_MOST),
    /** Not 127.0.0.1: the person says the return address is listed for the client. */
    registered: z.literal(true).optional(),
  }),
  z.strictObject({ remove: z.literal(true) }),
  /** The receptionists that read Google Meet's own transcripts, with a right of its own (PANT-4313). */
  z.strictObject({
    transcripts: z.array(slugField).min(1).max(CONNECT_MOST),
    registered: z.literal(true).optional(),
  }),
  /** The right to have Google write a transcript by itself, asked for apart. */
  z.strictObject({ transcripts_auto: z.literal(true), registered: z.literal(true).optional() }),
  z.strictObject({ transcripts_remove: z.literal(true) }),
]);

export interface GoogleRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  services: OperationServices;
  /** Shared with the approvals, whose return route finishes this consent too (person-route.ts). */
  consents: Consents;
  /** Google itself; a test stands in for it. */
  fetch?: typeof globalThis.fetch;
}

class GoogleRefusal extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_input' | 'not_through_door' = 'invalid_input',
  ) {
    super(message);
  }
}

/** What one receptionist reads and books with, as far as the install's Google client goes. */
interface Using {
  reading: boolean;
  booking: boolean;
  /** The calendar Cardea made for it in the account, kept when it is connected again. */
  calendar: string | undefined;
}

/**
 * The numbered steps to make the install's client, with the exact return address to copy. Google limits a client
 * that is not verified: it warns the person, and while the app is "Testing" the permission ends after seven days.
 */
export function googleClientSteps(back: { redirectUri: string; ready: boolean } | undefined) {
  const address = back?.redirectUri ?? null;
  return [
    {
      text: 'In Google Cloud, create a project (or pick one) and enable "Google Calendar API".',
      url: 'https://console.developers.google.com/apis/library/calendar-json.googleapis.com',
    },
    {
      text: 'Under Audience, choose Internal if it is offered. Otherwise choose External, then Publish app so it says "In production": while it says "Testing", the permission ends after seven days. Google has not verified your app, so it shows a warning when you connect; that is expected for your own client (choose Advanced, then continue).',
      url: 'https://console.developers.google.com/auth/audience',
    },
    back?.ready === true
      ? {
          text: 'Under Clients, choose Create client and the type "Desktop app".',
          url: 'https://console.developers.google.com/auth/clients',
        }
      : {
          text: `Under Clients, choose Create client and the type "Web application". Under Authorised redirect URIs, add exactly ${address ?? 'the address shown here'} and save.`,
          url: 'https://console.developers.google.com/auth/clients',
          copy: address,
        },
    {
      text: 'Copy the client id and the client secret into the boxes below. Cardea asks for them once, for every receptionist.',
    },
  ];
}

/** What reading Google Meet's own transcripts needs, and what it is good for (PANT-4313). */
const MEET_STEPS = [
  {
    text: 'In Google Cloud, in the project of the same client, enable "Google Meet REST API".',
    url: 'https://console.developers.google.com/apis/library/meet.googleapis.com',
  },
  { text: 'Press the button below and sign in with the same Google account as for the calendar.' },
  { text: 'Google asks for one right: to read your meetings. Say no, and the calendar goes on as before.' },
];

export function registerGoogleRoute(app: FastifyInstance, deps: GoogleRouteDeps): void {
  const { home, services, consents } = deps;
  /** Receptionists being connected or removed now: a second click applies nothing twice. */
  const busy = new Set<string>();
  /** One change of the install's Google at a time, so that a late answer is not stored beside a removal. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run);
    last = next.catch(() => {});
    return next;
  };
  // Counted up when the client is changed or the right is taken away: a consent is for what was so when it began.
  const since = { google: 0, meet: 0 };
  const unlessChanged =
    (right: keyof typeof since, finish: NonNullable<StartedConsent['finish']>, began = since[right]) =>
    (grant: Secret) =>
      inTurn(async () =>
        since[right] === began
          ? finish(grant)
          : {
              ok: false,
              lines: [
                'Nothing was stored: while you were at Google, this was removed in Cardea or the Google client was changed.',
                'Your Google account may still list the permission. If you want it after all, go back to Cardea and ask for it again.',
              ],
            },
      );
  const limits = (): GoogleLimits => (deps.fetch === undefined ? {} : { fetchImpl: deps.fetch });
  const approvalOf = (callerId: string) => `google-install-${callerId}`;
  const meetApprovalOf = (callerId: string) => `google-meet-${callerId}`;
  const backend = () => createLocalSecretBackend({ home, env: {} });
  // The person at the signed-in browser confirms this, as an approval there does (D110).
  const by: ChangeBy = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' };

  async function usingOf(slug: Slug, clientId: string | null): Promise<Using> {
    const read = await receptionistSettings(home, slug);
    const none = { reading: false, booking: false, calendar: undefined };
    if (!read.ok || clientId === null) return none;
    const { adapters } = read.settings.document;
    const ours = (capability: string, adapterId: string) => {
      const chosen = adapters[capability];
      return chosen?.id === adapterId && (chosen.settings as Record<string, unknown>)[GOOGLE_CLIENT_FIELD] === clientId
        ? (chosen.settings as Record<string, unknown>)
        : undefined;
    };
    const booking = ours(BOOKING_CAPABILITY, BOOKING_GOOGLE_ID);
    const calendar = booking?.[BOOKING_GOOGLE_CALENDAR_FIELD];
    return {
      reading: ours(CALENDAR_CAPABILITY, CALENDAR_GOOGLE_ID) !== undefined,
      booking: booking !== undefined,
      calendar: typeof calendar === 'string' && calendar !== '' ? calendar : undefined,
    };
  }

  /** Whether a receptionist reads Google Meet's transcripts, and whether its order for Google Meet asks for them. */
  async function transcriptsOf(slug: Slug) {
    const read = await receptionistSettings(home, slug);
    if (!read.ok) return { transcripts: false, transcripts_in_order: false };
    const { document } = read.settings;
    return {
      transcripts: meetingsOf(document).joiners.some(({ id }) => id === MEET_TRANSCRIPTS),
      transcripts_in_order: orderFor(document, 'google_meet').includes('afterwards'),
    };
  }

  async function view(request: FastifyRequest, caller: { id: string; receptionists: readonly string[] }) {
    const install = await installGoogle(home);
    const elsewhere = cameThroughDoor(request);
    const back = elsewhere ? undefined : returnAddressOf(request, deps.policy);
    const slugs = (await services.listReceptionists(home)).map((row) => String(row.slug));
    const receptionists = [];
    for (const slug of slugs) {
      if (!caller.receptionists.includes(slug)) continue;
      const using = await usingOf(slug as Slug, install.clientId);
      receptionists.push({
        slug,
        reading: using.reading,
        booking: using.booking,
        ...(await transcriptsOf(slug as Slug)),
      });
    }
    const rights = await meetRights(backend(), install.clientId);
    return {
      client: install.client,
      client_id: install.clientId,
      granted: install.granted,
      may_change: slugs.every((slug) => caller.receptionists.includes(slug)),
      redirect_uri: back?.redirectUri ?? null,
      ready: back?.ready === true,
      register: elsewhere ? GOOGLE_ELSEWHERE : back?.ready === true ? null : registerWords(back?.redirectUri),
      steps: install.client ? [] : googleClientSteps(back),
      // Started here and not come back: Google most likely refused the return address and showed its own error.
      problem:
        consents.waiting(approvalOf(caller.id)) || consents.waiting(meetApprovalOf(caller.id))
          ? `Google did not send you back yet. If Google said redirect_uri_mismatch or "invalid request", it did not take the return address: ${registerWords(back?.redirectUri)}`
          : null,
      quick:
        'No Google Cloud project? Cal.com is the quick way: one key, and it books on the calendars you link there.',
      transcripts: { read: rights.read, auto: rights.switch, steps: MEET_STEPS },
      receptionists,
      untrusted: { account: install.account },
    };
  }

  /** Reading and booking on Google for one receptionist, with the install's client and grant in its own store. */
  async function apply(slug: Slug, keys: InstallKeys, account: string | null): Promise<void> {
    if (services.chooseBooking === undefined) throw new GoogleRefusal('A calendar cannot be connected here.');
    const reading = await services.chooseBooking(home, {
      slug,
      capability: CALENDAR_CAPABILITY,
      answers: {
        [adapterChoiceKey(CALENDAR_CAPABILITY)]: CALENDAR_GOOGLE_ID,
        [adapterFieldKey(CALENDAR_GOOGLE_ID, GOOGLE_CLIENT_FIELD)]: keys.clientId,
        [adapterFieldKey(CALENDAR_GOOGLE_ID, GOOGLE_CALENDAR_FIELD)]: 'primary',
      },
      secrets: new Map([
        [adapterFieldKey(CALENDAR_GOOGLE_ID, GOOGLE_CLIENT_SECRET), keys.clientSecret],
        [adapterFieldKey(CALENDAR_GOOGLE_ID, CALENDAR_GRANT_FIELD), keys.grant],
      ]),
      by,
    });
    if (!reading.ok) throw new GoogleRefusal(`reading was not set up: ${reading.reason}`);
    const calendar = (await usingOf(slug, keys.clientId)).calendar ?? (await makeCalendar(slug, keys));
    const booking = await services.chooseBooking(home, {
      slug,
      capability: BOOKING_CAPABILITY,
      answers: {
        [adapterChoiceKey(BOOKING_CAPABILITY)]: BOOKING_GOOGLE_ID,
        [adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_CLIENT_FIELD)]: keys.clientId,
        [adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_CALENDAR_FIELD)]: calendar,
        ...(account !== null && isConciergeAccount(account)
          ? { [adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_ACCOUNT_FIELD)]: account }
          : {}),
      },
      secrets: new Map([
        [adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_CLIENT_SECRET), keys.clientSecret],
        [adapterFieldKey(BOOKING_GOOGLE_ID, BOOKING_GOOGLE_GRANT_FIELD), keys.grant],
      ]),
      by,
    });
    if (!booking.ok) throw new GoogleRefusal(`booking was not set up: ${booking.reason}`);
  }

  /** The receptionist's own calendar in the account, where Cardea books and nothing else is touched. */
  async function makeCalendar(slug: Slug, keys: InstallKeys): Promise<string> {
    const descriptor = services.wizard?.registry.get(BOOKING_GOOGLE_ID) as AdapterDescriptor<string> | undefined;
    if (descriptor === undefined) throw new GoogleRefusal('this build has no Google booking.');
    try {
      const own = new Map([
        [BOOKING_GOOGLE_CLIENT_SECRET, keys.clientSecret],
        [BOOKING_GOOGLE_GRANT_FIELD, keys.grant],
      ]);
      const setup = (await descriptor.create(heldInMemory(slug, slug, own), {
        clientId: keys.clientId,
      })) as GoogleBookingSetup;
      const made = await setup.provision(keys.grant, { signal: AbortSignal.timeout(ASK_LIMIT_MS) });
      return made.id;
    } catch (error) {
      const known = error instanceof CalendarReadError || error instanceof BookingError;
      throw new GoogleRefusal(
        `its calendar could not be made: ${known ? error.message : 'Google did not answer as expected.'}`,
      );
    }
  }

  /** Each receptionist in turn; one that fails is named and the others still go ahead. */
  async function applyAll(slugs: readonly Slug[], keys: InstallKeys, account: string | null) {
    if (slugs.some((slug) => busy.has(slug))) throw new GoogleRefusal('This is being done now. Wait a moment.');
    for (const slug of slugs) busy.add(slug);
    const connected: string[] = [];
    const failed: { receptionist: string; problem: string }[] = [];
    try {
      for (const slug of slugs) {
        try {
          await apply(slug, keys, account);
          connected.push(slug);
        } catch (error) {
          if (!(error instanceof GoogleRefusal)) throw error;
          failed.push({ receptionist: slug, problem: error.message });
        }
      }
    } finally {
      for (const slug of slugs) busy.delete(slug);
    }
    return { connected, failed };
  }

  /** What the page Google sends the person back to says. */
  function doneLines(
    account: string | null,
    out: { connected: string[]; failed: { receptionist: string; problem: string }[] },
  ) {
    const who = account === null ? 'your Google account' : `the Google account ${account}`;
    return [
      ...(out.connected.length > 0
        ? [`Google is connected with ${who}. It reads events and books for ${out.connected.join(', ')}.`]
        : [`Google is connected with ${who}, but no receptionist is set up on it yet.`]),
      ...out.failed.map(({ receptionist, problem }) => `Not ${receptionist}: ${problem}`),
    ];
  }

  async function connect(request: FastifyRequest, callerId: string, slugs: Slug[], registered: boolean) {
    const keys = await installGoogleKeys(home);
    if (keys?.grant === undefined && cameThroughDoor(request))
      throw new GoogleRefusal(GOOGLE_ELSEWHERE, 'not_through_door');
    if (keys === undefined) throw new GoogleRefusal('Give the Google client first.');
    const { grant } = keys;
    if (grant !== undefined) {
      const { account } = await installGoogle(home);
      const out = await applyAll(slugs, { ...keys, grant }, account);
      return { ...out, untrusted: { account } };
    }
    const back = returnAddressOf(request, deps.policy);
    if (back === undefined) throw new GoogleRefusal('This page was not opened from an address Cardea knows.');
    if (!back.ready && !registered) throw new GoogleRefusal(registerWords(back.redirectUri));
    const url = consents.start({
      kind: 'google',
      approvalId: approvalOf(callerId),
      callerId,
      clientId: keys.clientId,
      clientSecret: keys.clientSecret,
      typed: new Map(),
      redirectUri: back.redirectUri,
      host: back.host,
      // Seeing and editing calendars covers both reading events and booking on a calendar of its own.
      scopes: [GOOGLE_CONCIERGE_SCOPE],
      exact: true,
      finish: unlessChanged('google', async (given) => {
        let account: string | null = null;
        try {
          account = await googleAccount({
            clientId: keys.clientId,
            clientSecret: keys.clientSecret,
            grant: given,
            limits: limits(),
            signal: AbortSignal.timeout(ASK_LIMIT_MS),
          });
        } catch {
          // Only the name on the page is missing; the grant works or the receptionists below say it does not.
        }
        await storeInstallGrant(home, given, account);
        const out = await applyAll(slugs, { ...keys, grant: given }, account);
        return { ok: out.connected.length > 0, lines: doneLines(account, out) };
      }),
    });
    return { consent_url: url };
  }

  /** Adds what reads the transcripts to each receptionist chosen: one that fails is named, the others go ahead. */
  async function addTranscripts(slugs: readonly Slug[]) {
    const lines: string[] = [];
    let ok = true;
    for (const slug of slugs) {
      const now = await transcriptsOf(slug);
      const added = now.transcripts
        ? { ok: true as const }
        : await services.meetings?.addJoiner(
            home,
            { slug, adapter: MEET_TRANSCRIPTS, settings: {}, secrets: new Map() },
            by,
          );
      if (added?.ok !== true) {
        ok = false;
        lines.push(`Not ${slug}: ${added?.reason ?? 'meetings are not part of this Cardea.'}`);
      } else if (now.transcripts_in_order) lines.push(`${slug} reads them after a meeting it could not hear.`);
      else
        lines.push(
          `One step is left for ${slug}: in Settings, under the ways into your meetings, put "The service's own transcript, afterwards" into the order of Google Meet. Until then it reads none.`,
        );
    }
    return { ok, lines };
  }

  /** Google's page for one right more. The calendar's grant is another one, so a no there leaves it alone. */
  async function askRight(
    request: FastifyRequest,
    callerId: string,
    right: MeetRight,
    registered: boolean,
    after: () => Promise<{ ok: boolean; lines: string[] }>,
  ) {
    if (cameThroughDoor(request)) throw new GoogleRefusal(GOOGLE_ELSEWHERE, 'not_through_door');
    const keys = await installGoogleKeys(home);
    if (keys === undefined) throw new GoogleRefusal('Give the Google client first.');
    const back = returnAddressOf(request, deps.policy);
    if (back === undefined) throw new GoogleRefusal('This page was not opened from an address Cardea knows.');
    if (!back.ready && !registered) throw new GoogleRefusal(registerWords(back.redirectUri));
    const { clientId, clientSecret } = keys;
    const url = consents.start({
      kind: 'meet',
      approvalId: meetApprovalOf(callerId),
      callerId,
      clientId,
      clientSecret,
      typed: new Map(),
      redirectUri: back.redirectUri,
      host: back.host,
      scopes: [MEET_RIGHTS[right].scope],
      exact: true,
      finish: unlessChanged('meet', async (grant) => {
        await storeMeetRight(backend(), right, { clientId, clientSecret, grant });
        return after();
      }),
    });
    return { consent_url: url };
  }

  /** Takes the transcripts away again. Giving a grant up at Google ends all of the client's, the calendar's too. */
  async function removeTranscripts() {
    since.meet += 1;
    const removed: string[] = [];
    for (const { slug } of await services.listReceptionists(home)) {
      if (!(await transcriptsOf(slug as Slug)).transcripts) continue;
      const gone = await services.meetings?.removeJoiner(home, { slug: slug as Slug, adapter: MEET_TRANSCRIPTS }, by);
      if (gone?.ok !== true) throw new GoogleRefusal(`${slug} still reads them: ${gone?.reason ?? 'try again.'}`);
      removed.push(slug);
    }
    await removeMeetRights(backend());
    return { removed };
  }

  /** Gives the grant up at Google, then takes Google away from every receptionist on the install's client. */
  async function remove() {
    const install = await installGoogleKeys(home);
    if (install === undefined) return { removed: [] };
    const drop = services.dropGoogle;
    if (drop === undefined) throw new GoogleRefusal('Google cannot be removed here.');
    const store = backend();
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug as Slug);
    const affected: { slug: Slug; using: Using }[] = [];
    for (const slug of slugs) {
      const using = await usingOf(slug, install.clientId);
      if (using.reading || using.booking) affected.push({ slug, using });
    }
    if (affected.some(({ slug }) => busy.has(slug))) throw new GoogleRefusal('This is being done now. Wait a moment.');
    // Every grant held for this client: the install's and any a receptionist was given on its own before.
    const grants = new Set<string>();
    if (install.grant !== undefined) grants.add(install.grant.reveal());
    for (const grant of await meetGrants(store)) grants.add(grant);
    for (const { slug, using } of affected) {
      for (const [on, adapterId] of [
        [using.reading, CALENDAR_GOOGLE_ID],
        [using.booking, BOOKING_GOOGLE_ID],
      ] as const) {
        const held = on ? await store.read(secretKey(slug, adapterId, CALENDAR_GRANT_FIELD)) : undefined;
        if (held !== undefined) grants.add(held);
      }
    }
    for (const grant of grants) {
      if (!(await revokeGoogleGrant(Secret.of(grant), limits(), AbortSignal.timeout(ASK_LIMIT_MS)))) {
        throw new GoogleRefusal(
          'Google could not be reached to give the permission up. Nothing changed. Try again in a minute.',
        );
      }
    }
    since.google += 1;
    since.meet += 1;
    const removed: string[] = [];
    for (const { slug } of affected) busy.add(slug);
    try {
      for (const { slug, using } of affected) {
        for (const [on, capability, adapterId] of [
          [using.reading, CALENDAR_CAPABILITY, CALENDAR_GOOGLE_ID],
          [using.booking, 'booking', BOOKING_GOOGLE_ID],
        ] as const) {
          if (!on) continue;
          const cleared = await drop(home, { slug, capability }, by);
          if (!cleared.ok) throw new GoogleRefusal(`${slug} still uses Google: ${cleared.reason}`);
          for (const name of [GOOGLE_CLIENT_SECRET, CALENDAR_GRANT_FIELD])
            await store.remove(secretKey(slug, adapterId, name));
        }
        removed.push(slug);
      }
    } finally {
      for (const { slug } of affected) busy.delete(slug);
    }
    const others = (await removeTranscripts()).removed;
    await removeInstallGrant(home);
    return { removed: [...new Set([...removed, ...others])] };
  }

  app.post(GOOGLE_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    if (services.wizard === undefined) return apiError(reply, 'unsupported_surface');
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input', 'That does not look right. Check it and try again.');
    const ask = parsed.data;
    const slugs = (await services.listReceptionists(home)).map((row) => String(row.slug));
    const reachesAll = slugs.every((slug) => caller.receptionists.includes(slug));
    try {
      if ('client_id' in ask) {
        if (!reachesAll) return apiError(reply, 'forbidden');
        if (!isClientId(ask.client_id)) {
          throw new GoogleRefusal(
            'That client id does not look right: copy it again from Google Cloud. It ends in .apps.googleusercontent.com.',
          );
        }
        await inTurn(async () => {
          since.google += 1;
          since.meet += 1;
          await storeInstallClient(home, ask.client_id, Secret.of(ask.client_secret));
          await renewMeetClient(backend(), ask.client_id, Secret.of(ask.client_secret));
        });
        return await view(request, caller);
      }
      if ('connect' in ask) {
        const chosen = [...new Set(ask.connect)] as Slug[];
        if (!chosen.every((slug) => caller.receptionists.includes(slug) && slugs.includes(slug))) {
          return apiError(reply, 'forbidden');
        }
        return await connect(request, caller.id, chosen, ask.registered === true);
      }
      if ('transcripts' in ask) {
        // The right is the install's, whoever's meetings it then reads.
        if (!reachesAll) return apiError(reply, 'forbidden');
        const chosen = [...new Set(ask.transcripts)] as Slug[];
        if (!chosen.every((slug) => slugs.includes(slug))) return apiError(reply, 'forbidden');
        return await askRight(request, caller.id, 'read', ask.registered === true, async () => {
          const { ok, lines } = await addTranscripts(chosen);
          return { ok, lines: ["Cardea may read Google Meet's own transcripts now.", ...lines] };
        });
      }
      if ('transcripts_auto' in ask) {
        if (!reachesAll) return apiError(reply, 'forbidden');
        return await askRight(request, caller.id, 'switch', ask.registered === true, async () => ({
          ok: true,
          lines: [
            'Cardea may have Google write a transcript by itself now. It does so for a meeting only after you approve it there.',
          ],
        }));
      }
      if ('transcripts_remove' in ask) {
        if (!reachesAll) return apiError(reply, 'forbidden');
        return await inTurn(removeTranscripts);
      }
      if ('remove' in ask) {
        if (!reachesAll) return apiError(reply, 'forbidden');
        return await inTurn(remove);
      }
      return await view(request, caller);
    } catch (error) {
      if (error instanceof GoogleRefusal) return apiError(reply, error.code, error.message);
      throw error;
    }
  });
}

type InstallKeys = { clientId: string; clientSecret: Secret; grant: Secret };

/** What to change when Google does not send the person back to an address other than 127.0.0.1. */
function registerWords(redirectUri: string | undefined): string {
  return `Google sends you back only to an address your Google client lists. In Google Cloud, open the client (a Web application client), add ${redirectUri ?? 'this address'} under Authorised redirect URIs, save, then connect again here and say you added it. Or open Cardea at http://127.0.0.1 on the computer it runs on, with a Desktop app client.`;
}
