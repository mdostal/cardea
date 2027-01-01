// What a person does in the signed-in browser and nobody else can ask for (D110, PANT-3397): decide a pending
// approval, give the install's model its key, and give one receptionist's carrier, calendar, joiner or channel its
// keys (PANT-3412). None is an operation, so the operator API with a token and
// MCP have no form of them. Trust rules:
// - only a browser session (`ui` token, made with a one-time code from the terminal) gets past the door, from a
//   page of this listener; an API token, the operator token and MCP are refused;
// - an approval is applied through the same port as `cardea approve`, with the session as the approver;
// - several approvals one helper asked for may be approved together, each applied and recorded on its own, and a
//   request that ran out may be asked again, which only makes a new pending approval (PANT-3542);
// - a change whose target was changed since it was asked shows both values and is applied only once the person
//   has seen them (PANT-3542);
// - what `terminalOnly` names still waits for the terminal, whoever asks;
// - a key arrives in the request body, goes to the secret store, and is in no answer, log line or audit row;
// - Gmail's grant (PANT-3413) is Google's consent in this same browser: the person is sent to Google, Google sends
//   them back to GOOGLE_RETURN_ROUTE with a code and the `state` only this session was given, and the code is traded
//   here with the PKCE verifier that never left this process. The code and the tokens are in no answer or log line.
//   A Google calendar chosen for reading or booking in Settings (PANT-3414) gets its grant the same way; for booking
//   with no calendar named, Cardea then makes the receptionist's own calendar in that account.
import { randomBytes } from 'node:crypto';
import type { AdapterDescriptor, Registry } from '@cardea/conversation';
import { Secret } from '@cardea/conversation';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  BOOKING_GOOGLE_CALENDAR_FIELD,
  BOOKING_GOOGLE_CLIENT_FIELD,
  BOOKING_GOOGLE_ID,
  BOOKING_GOOGLE_MADE_CALENDAR,
  type GoogleBookingSetup,
} from '../../adapters/booking/google/index.js';
import { redeemGrant } from '../../adapters/calendar/google/grant.js';
import {
  CALENDAR_GOOGLE_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_CONCIERGE_SCOPE,
  GOOGLE_SCOPE,
  isClientId,
} from '../../adapters/calendar/google/settings.js';
import {
  GMAIL,
  GMAIL_CLIENT_ID,
  GMAIL_GRANT,
  GMAIL_SCOPES,
  GmailSettings,
} from '../../adapters/channel/gmail/settings.js';
import { FLAYR, FLAYR_KEY } from '../../adapters/character/flayr.js';
import { DEEP_ADAPTERS } from '../../adapters/llm/deep.js';
import { SPEECH_SERVER_KEY_SECRET, speechKeyOf } from '../../adapters/voice-runtime/livekit/descriptor.js';
import { LIVEKIT_RUNTIME_ID } from '../../adapters/voice-runtime/livekit/runtime.js';
import { BOOKING_CAPABILITY } from '../../capabilities.js';
import { connectFlayrKey, FlayrKeyError } from '../../character/flayr-key.js';
import {
  type FlayrLinkClock,
  type FlayrLinkEnd,
  FlayrLinkError,
  pollFlayrLink,
  startFlayrLink,
} from '../../character/flayr-link.js';
import { BookingError } from '../../contracts/booking.js';
import { CALENDAR_GRANT_FIELD, CalendarGrantError, CalendarReadError } from '../../contracts/calendar.js';
import { REFUSED_OPERATIONS } from '../../door/routes.js';
import type { HomePath } from '../../home/resolve.js';
import { extendWholeSessions } from '../../home/token.js';
import { callerOf } from '../../http/auth.js';
import { slugField } from '../../operations/ops/fields.js';
import {
  assertReceptionistAllowed,
  ForbiddenOperationError,
  OperationError,
  outdatedReason,
} from '../../operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationServices } from '../../operations/types.js';
import { connectionKey, meetingsOf } from '../../settings/schema.js';
import { receptionistSettings } from '../../settings/service.js';
import { SETUP_HELPER_SLUG } from '../../setup-chat/helper.js';
import { chooseModel, type InstallModel, modelChoices, tryInstallModel } from '../../setup-chat/model.js';
import { hasRegistry } from '../../setup-chat/store.js';
import type { Slug } from '../../store/slug.js';
import { heldInMemory } from '../../wizard/booking-event.js';
import { checkFailureLines, checkGuide } from '../../wizard/guide.js';
import { adapterFieldKey } from '../../wizard/plan.js';
import { type KeyField, keyFieldsOf } from '../../wizard/secret-fields.js';
import { CALENDAR_CAPABILITY } from '../../wizard/steps/core.js';
import { LOCAL_VOICE_RULE, LOCAL_VOICE_RULE_VERSION } from '../../wizard/steps/reach.js';
import { apiError } from '../api/errors.js';
import { describeTargetChange, targetChangedSince } from '../approvals/gate.js';
import type { PendingApproval } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { isSameOrigin, type OriginPolicy, RETURN_ROUTE, validatedHost } from '../guards.js';
import { buildUntrustedEnvelope } from '../untrusted.js';
import { BROWSER_OPERATIONS } from './browser-operations.js';
import {
  type ConsentKind,
  type Consents,
  createConsents,
  GOOGLE_ELSEWHERE,
  GOOGLE_RETURN_ROUTE,
  RETURN_HEADERS,
  returnAddressOf,
  returnPage,
} from './google-consent.js';
import { cameThroughDoor } from './this-computer.js';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
/** Links the install's Flayr account with a device code (s20-flayr-link, D112). */
export const FLAYR_ROUTE = '/api/v1/ui/flayr';
/**
 * The keys of one adapter one receptionist uses: its carrier, calendar, joiner or a channel (PANT-3412); and the
 * install's one Flayr read key, pasted when Flayr cannot start a link (PANT-3536).
 */
export const KEY_ROUTE = '/api/v1/ui/key';

/**
 * Capabilities whose keys this route never takes: the model has its own route, a rented host and remote backup
 * keep their terminal rules (money, D110), and the Flayr key is the install's, not a receptionist's (its own body).
 */
const NOT_HERE = new Set(['llm', 'host', 'storage']);

/** Admin operations no screen asks for by name, but whose approvals a person meets while setting up. */
const ALSO_IN_THE_BROWSER = new Set([
  'assistants.set',
  'channels.audience',
  'channels.connect',
  'contacts.forget',
  'contacts.identities.link',
  'operator_address.set',
  'outreach.unmark',
  'phone_agent.publish',
  'roles.assign',
  'settings.adapter',
  'trust.promote',
]);

/** One line of printable characters: nothing that could start another line of the secret file. */
export const keyValue = z.string().regex(/^[\x21-\x7e]{1,4096}$/);

/**
 * Admin operations a screen asks for whose approval stays at the terminal all the same (docs/browser-approvals.md):
 * moving an install, an update and a backup, asked for on Settings, "Where it runs" (PANT-3529).
 */
const STILL_AT_THE_TERMINAL = new Set([
  'where.move',
  'where.pack',
  'where.unpack',
  'where.answer',
  'update.apply',
  'receptionist.backup',
]);

export const ONLY_AT_THE_TERMINAL = 'This change is decided at a terminal on purpose, so no page approves it.';

/**
 * True when `op` is decided at a terminal only: it needs a code or a key typed there, it is confirmed part by
 * part there, or it is an admin change outside setup (tokens, updates, money, another agent let in).
 */
export function terminalOnly(op: AnyOperation | undefined, input: unknown, services: OperationServices): boolean {
  if (op === undefined || op.terminalCode === true || op.confirm?.batch !== undefined) return true;
  if (STILL_AT_THE_TERMINAL.has(op.name)) return true;
  if (op.scopes.includes('admin') && !Object.hasOwn(BROWSER_OPERATIONS, op.name) && !ALSO_IN_THE_BROWSER.has(op.name)) {
    return true;
  }
  const parsed = op.input.safeParse(input);
  return (
    !parsed.success ||
    ((op.terminalSecrets?.(parsed.data, services) ?? []).length > 0 && !keysTypedHere(op, parsed.data)) ||
    (op.terminalOnlyWhen?.(parsed.data) ?? false)
  );
}

/** Verifying the Slack DM private notes go to: its code is typed with Approve, never sent with the request. */
const NOTE_VERIFY = 'meetings.companion.slack.verify';

/**
 * True when the keys an operation asks at the terminal may be typed in the page instead, as part of approving
 * (PANT-3412): a channel's keys. Gmail's too (PANT-3413): its grant is Google's consent in this same browser.
 * And the code Cardea sent to the Slack DM for private notes (PANT-3505).
 */
function keysTypedHere(op: AnyOperation, input: unknown): boolean {
  if (op.name === NOTE_VERIFY) return true;
  const { adapter } = input as { adapter?: unknown };
  return op.name === 'channels.connect' && typeof adapter === 'string';
}

/** The box for that code: its name and label as the operation asks it at the terminal. */
function noteCodeFields(op: AnyOperation, input: unknown, services: OperationServices): KeyField[] {
  return (op.terminalSecrets?.(input as never, services) ?? []).map((field) => ({
    name: field.name,
    // Read in "Type the ... first." too, so a name without an article.
    label: 'six-digit code from Slack',
    required: true,
    about: 'Cardea sent it to the Slack direct message a moment ago. It works for ten minutes and five tries.',
    looks_like: '123456',
  }));
}

/** True for a pending `channels.connect` of Gmail, whose approval sends the person to Google's consent. */
function isGmailConnect(
  op: AnyOperation,
  input: unknown,
): input is { slug: string; adapter: string; account?: string; settings?: Record<string, unknown> } {
  return op.name === 'channels.connect' && (input as { adapter?: unknown }).adapter === GMAIL;
}

/** The box for the Google client id, when the change does not name one: not secret, typed with the secret. */
const CLIENT_ID_FIELD: KeyField = {
  name: GMAIL_CLIENT_ID,
  label: 'Google client id',
  required: true,
  about: 'Not secret: the client id of your Google app, ending in .apps.googleusercontent.com.',
  looks_like: '1234-abcd.apps.googleusercontent.com',
};

/** True for the grant box of a Google calendar: nobody types it, it comes from Google's consent (PANT-3414). */
function isGoogleGrant(adapterId: string, field: string): boolean {
  return (adapterId === CALENDAR_GOOGLE_ID || adapterId === BOOKING_GOOGLE_ID) && field === CALENDAR_GRANT_FIELD;
}

/** A Settings change of a Google calendar that still needs Google's consent before it can apply. */
interface CalendarConsent {
  kind: 'calendar' | 'booking';
  adapterId: string;
  slug: Slug;
  /** The client id the change names, when it names one that looks right. */
  clientId: string | undefined;
  /** Booking with no calendar named: Cardea makes the receptionist's own once Google said yes. */
  makeCalendar: boolean;
}

/** What a Google consent asks for, and the plain words the page and the person see about it. */
const CONSENT_WORDS: Record<
  ConsentKind,
  { failed: string; again: string; allow: string; purpose: string; short: string }
> = {
  gmail: {
    failed: 'Gmail was not connected',
    again: 'approve Connect Gmail again',
    allow: 'allow both: reading mail and composing drafts',
    purpose: 'Approving sends you to Google, where you allow Cardea to read mail and compose drafts.',
    short: 'Google did not give both permissions',
  },
  calendar: {
    failed: 'The calendar was not connected',
    again: 'approve the calendar change again',
    allow: 'allow Cardea to read your calendar events',
    purpose: 'Approving sends you to Google, where you allow Cardea to read your calendar events.',
    short: 'Google did not give the permission to read events',
  },
  booking: {
    failed: 'Booking on Google Calendar was not set up',
    again: 'approve the booking change again',
    allow: 'sign in as the concierge account and allow Cardea to manage its calendars',
    purpose:
      'Approving sends you to Google: sign in as the concierge account and allow Cardea to manage its calendars. Cardea then makes this receptionist its own calendar there.',
    short: 'Google did not give the permission to manage calendars',
  },
  // One right more on the same Google client (PANT-4313): the calendar's own permission is another one.
  meet: {
    failed: 'That right was not given, and your calendar goes on as before',
    again: 'ask for it again there',
    allow: 'allow that one right',
    purpose: 'Google asks for one right: to read your meetings.',
    short: 'Google did not give that right',
  },
  google: {
    failed: 'Google was not connected',
    again: 'press Connect Google again',
    allow: 'allow Cardea to see and edit your calendars',
    purpose:
      'Connecting sends you to Google, where you allow Cardea to see and edit your calendars: it reads your events and books on a calendar of its own for each receptionist you chose.',
    short: 'Google did not give the permission to manage calendars',
  },
};

/** The keys an approval may carry, typed by the person who approves it; each name as the operation expects it. */
const approvalKeysField = z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/), keyValue);

const approvalId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** The most approvals one Approve button applies together (PANT-3542). */
export const APPROVE_ALL_MAX = 50;

const approvalBody = z.union([
  z.strictObject({
    id: approvalId,
    // `ask_again`: a request that ran out becomes a new pending approval with the same change (PANT-3542).
    decision: z.enum(['show', 'refuse', 'ask_again']),
  }),
  z.strictObject({
    id: approvalId,
    decision: z.literal('approve'),
    keys: approvalKeysField.optional(),
    /** Gmail from an address that is not 127.0.0.1: the person says they registered the return address. */
    registered: z.literal(true).optional(),
    /** The person saw both values of a target changed since the request was made (PANT-3542). */
    changed_seen: z.literal(true).optional(),
  }),
  z.strictObject({
    // Several pending approvals the same helper asked for, approved with one button; each is applied on its own.
    ids: z.array(approvalId).min(1).max(APPROVE_ALL_MAX),
    decision: z.literal('approve_all'),
  }),
]);

const modelBody = z.union([
  z.strictObject({}),
  z.strictObject({
    adapter: z.string().min(1).max(100),
    settings: z.record(z.string().max(64), z.union([z.string().max(500), z.boolean()])).default({}),
    keys: z.record(z.string().max(64), keyValue).default({}),
  }),
]);

/** `{ receptionist, adapter }` asks which keys it takes; with `keys` it stores them. */
const keyBody = z.strictObject({
  receptionist: slugField,
  adapter: z
    .string()
    .regex(/^[a-z][a-z0-9_-]*\.[a-z0-9][a-z0-9.-]*$/)
    .max(100),
  keys: z.record(z.string().regex(/^[A-Za-z0-9_]{1,64}$/), keyValue).optional(),
});

/**
 * The install's Flayr read key (PANT-3536): no receptionist, since one key serves the install. `wide` keeps a key
 * Flayr says can do more than read, once the person chose to go on.
 */
const flayrKeyBody = z.strictObject({
  adapter: z.literal(FLAYR),
  keys: z.strictObject({ [FLAYR_KEY]: keyValue }),
  wide: z.literal(true).optional(),
});

/** `{}` starts a link, `{ id }` reads how the started one stands. */
const flayrBody = z.union([z.strictObject({}), z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) })]);

type FlayrLinkState = 'waiting' | FlayrLinkEnd | 'failed';

/** Waits like a timer that never holds the process open and ends at once when the link is stopped. */
function stoppableClock(signal: AbortSignal): FlayrLinkClock {
  return {
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref();
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      }),
  };
}

export type SaveModel = (
  home: HomePath,
  choice: InstallModel,
  keys: ReadonlyMap<string, string>,
  surface: 'api',
) => Promise<void>;

/** Stores one receptionist's keys for one adapter: every key or none (`settings/adapter-keys.ts`). */
export type SaveAdapterKeys = (
  home: HomePath,
  slug: string,
  adapterId: string,
  keys: ReadonlyMap<string, string>,
) => Promise<void>;

export interface PersonRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  ops: OperationRegistry;
  /** Stores the install's model and its key. Handed in by `core/main.ts`: only settings/ writes settings. */
  saveModel: SaveModel;
  /** Stores one receptionist's adapter keys. Handed in by `core/main.ts` for the same reason. */
  saveKeys: SaveAdapterKeys;
  services: OperationServices;
  env: Record<string, string | undefined>;
  /** Asks a provider whether a typed key works; a test stands in for the provider. */
  fetch?: typeof globalThis.fetch;
  /** Google consents waiting for the person, shared with the install's one Google sign-in (google-route.ts). */
  consents?: Consents;
}

/** The signed-in browser session that may change things, or `undefined` once the refusal was sent. */
export function signedInPerson(request: FastifyRequest, reply: FastifyReply, policy: OriginPolicy) {
  reply.header('cache-control', 'no-store');
  const caller = callerOf(request);
  if (caller?.kind === 'ui' && caller.scopes.includes('write') && isSameOrigin(request, policy)) return caller;
  void apiError(reply, 'forbidden');
  return undefined;
}

export function registerPersonRoutes(app: FastifyInstance, deps: PersonRouteDeps): void {
  const { home, ops, services } = deps;
  const port = createTerminalApprovals({ home, ops, services });
  /** Approvals being decided now: a second click while the first still runs applies nothing twice. */
  const deciding = new Set<string>();
  /** The install's one Flayr link in progress; a new start stops the one before. Holds no key. */
  let flayrLink: { id: string; state: FlayrLinkState; stop: AbortController } | undefined;
  /** Google consents waiting for the person to come back (PANT-3413); in memory only, ten minutes each. */
  const consents = deps.consents ?? createConsents();
  app.addHook('onClose', async () => {
    flayrLink?.stop.abort();
    consents.clear();
  });

  const person = (request: FastifyRequest, reply: FastifyReply) => signedInPerson(request, reply, deps.policy);

  const reachesAll = (reach: readonly string[], slugs: readonly string[]) =>
    slugs.every((slug) => reach.includes(slug));

  /** True when the session may decide it: all of the install, or the one receptionist it is about. */
  function mayDecide(
    caller: { receptionists: readonly string[] },
    pending: PendingApproval,
    op: AnyOperation,
    input: unknown,
    slugs: readonly string[],
  ): boolean {
    if (reachesAll(caller.receptionists, slugs)) return true;
    if (pending.receptionistSlug === null || !caller.receptionists.includes(pending.receptionistSlug)) return false;
    try {
      assertReceptionistAllowed(op, input, { receptionists: [...caller.receptionists] });
      return true;
    } catch (error) {
      if (error instanceof ForbiddenOperationError) return false;
      throw error;
    }
  }

  /**
   * The Google calendar a pending Settings change chooses for reading or booking, when it still needs Google's
   * consent: no grant is stored yet, or it books and names no calendar, so one is made with a fresh grant.
   */
  async function calendarConsent(op: AnyOperation, input: unknown): Promise<CalendarConsent | undefined> {
    if (op.name !== 'settings.wizard') return undefined;
    const parsed = op.input.safeParse(input);
    if (!parsed.success) return undefined;
    const given = parsed.data as Record<string, unknown>;
    const capability = given.capability;
    const kind =
      capability === CALENDAR_CAPABILITY ? 'calendar' : capability === BOOKING_CAPABILITY ? 'booking' : undefined;
    if (kind === undefined) return undefined;
    const adapterId = kind === 'calendar' ? CALENDAR_GOOGLE_ID : BOOKING_GOOGLE_ID;
    const slug = given.slug as Slug;
    const read = await receptionistSettings(home, slug);
    const chosen =
      given.adapter ??
      given[`adapters.${capability}`] ??
      (read.ok ? read.settings.document.adapters[kind]?.id : undefined);
    if (chosen !== adapterId) return undefined;
    const answer = (field: string) => String(given[adapterFieldKey(adapterId, field)] ?? '').trim();
    const makeCalendar = kind === 'booking' && answer(BOOKING_GOOGLE_CALENDAR_FIELD) === '';
    const present = services.wizard?.secretPresent;
    const granted = present !== undefined && (await present(home, { slug, adapterId, name: CALENDAR_GRANT_FIELD }));
    if (granted && !makeCalendar) return undefined;
    const clientId = answer(BOOKING_GOOGLE_CLIENT_FIELD);
    return { kind, adapterId, slug, clientId: isClientId(clientId) ? clientId : undefined, makeCalendar };
  }

  /**
   * The key boxes a pending change shows to the person approving it (PANT-3412), named as the operation reads
   * them: a Settings change of a carrier, calendar, joiner or channel asks the keys its adapter does not hold
   * yet; a channel connected in the page asks the channel's keys. Anything else asks none here.
   */
  async function approvalKeys(op: AnyOperation, input: unknown): Promise<KeyField[]> {
    const registry: Registry | undefined = services.wizard?.registry;
    const parsed = op.input.safeParse(input);
    if (op.name === NOTE_VERIFY && parsed.success) return noteCodeFields(op, parsed.data, services);
    if (registry === undefined || !parsed.success) return [];
    const given = parsed.data as Record<string, unknown>;
    if (op.name === 'channels.connect' && keysTypedHere(op, given)) {
      const adapter = registry.get(String(given.adapter));
      const declared = new Set((op.terminalSecrets?.(given, services) ?? []).map((field) => field.name));
      const fields = adapter === undefined ? [] : keyFieldsOf(adapter).filter((field) => declared.has(field.name));
      const named = (given.settings as Record<string, unknown> | undefined)?.client_id;
      return isGmailConnect(op, given) && named === undefined ? [CLIENT_ID_FIELD, ...fields] : fields;
    }
    if (op.name !== 'settings.wizard') return [];
    const capability = given.capability;
    const slug = given.slug as Slug;
    if (typeof capability !== 'string' || capability === 'phone' || NOT_HERE.has(capability)) return [];
    const read = await receptionistSettings(home, slug);
    const chosen =
      given.adapter ??
      given[`adapters.${capability}`] ??
      (read.ok ? read.settings.document.adapters[capability]?.id : undefined);
    const adapter = typeof chosen === 'string' ? registry.get(chosen) : undefined;
    if (adapter === undefined || adapter.id === FLAYR || NOT_HERE.has(adapter.capability)) return [];
    const present = services.wizard?.secretPresent;
    // Google's consent needs the client secret here, stored or not: a stored one is never read back.
    const consent = await calendarConsent(op, given);
    const fields: KeyField[] = [];
    for (const field of keyFieldsOf(adapter)) {
      if (isGoogleGrant(adapter.id, field.name)) continue;
      const needed = consent !== undefined && field.name === GOOGLE_CLIENT_SECRET;
      if (!needed && present !== undefined && (await present(home, { slug, adapterId: adapter.id, name: field.name })))
        continue;
      fields.push({ ...field, name: adapterFieldKey(adapter.id, field.name) });
    }
    return fields;
  }

  app.post(APPROVAL_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = approvalBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    const throughDoor = cameThroughDoor(request);
    const doorRefusal = (name: string) =>
      throughDoor && Object.hasOwn(REFUSED_OPERATIONS, name) ? REFUSED_OPERATIONS[name] : undefined;
    if (body.data.decision === 'approve_all') return approveAll(reply, caller, body.data.ids, throughDoor);
    const { id, decision } = body.data;
    if (decision === 'ask_again') return askAgain(reply, caller, id, throughDoor);
    const pending = (await port.list()).find((one) => one.id === id);
    if (pending === undefined)
      return apiError(reply, 'invalid_input', 'It was already decided, or it ran out of time.');
    const input: unknown = JSON.parse(pending.inputJson);
    const op = ops.get(pending.operation);
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (op !== undefined && !mayDecide(caller, pending, op, input, slugs)) return apiError(reply, 'forbidden');
    if (op === undefined) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
    const changed = await targetChangedSince(op, pending, { home, services });
    if (decision === 'show') {
      const notHere = doorRefusal(op.name);
      const only = notHere === undefined && terminalOnly(op, input, services);
      const calendar = only || notHere !== undefined ? undefined : await calendarConsent(op, input);
      const consent =
        only || notHere !== undefined
          ? undefined
          : isGmailConnect(op, input)
            ? googleReturn(request, id, 'gmail')
            : calendar === undefined
              ? undefined
              : googleReturn(request, id, calendar.kind, calendarWizard(calendar));
      // Through the page for all companies Google cannot come back: said before the button, and no key is asked.
      const elsewhere =
        throughDoor && consent !== undefined && !(isGmailConnect(op, input) && (await connected(input)));
      const check = { home, services };
      const outdated = await outdatedReason(op, check, input);
      return {
        summary: pending.summary,
        details:
          only || outdated !== undefined
            ? []
            : ((await op.approvalDetails?.(op.input.parse(input) as never, check)) ?? []),
        ...(outdated === undefined ? {} : { outdated }),
        terminal_only: only,
        ...(notHere === undefined ? {} : { not_here: notHere }),
        // Boxes only, never a value: a key typed here goes with Approve and is not kept with the request.
        keys: only || elsewhere || notHere !== undefined ? [] : await approvalKeys(op, input),
        ...(consent === undefined
          ? {}
          : {
              google_consent: elsewhere
                ? {
                    ...consent,
                    redirect_uri: null,
                    host: null,
                    ready: false,
                    register: GOOGLE_ELSEWHERE,
                    not_here: true,
                  }
                : consent,
            }),
        asked_by: pending.requester ?? null,
        // Both values, shown before Approve; Approve then says they were seen (PANT-3542).
        ...(changed === undefined
          ? {}
          : {
              changed: {
                name: changed.name,
                before: changed.before,
                now: changed.now,
                text: describeTargetChange(changed),
              },
            }),
      };
    }
    if (deciding.has(id)) return apiError(reply, 'invalid_input', 'This is being applied now.');
    deciding.add(id);
    try {
      if (decision === 'refuse') {
        const refused = await port.refuse(id, caller.id);
        return refused.ok ? { refused: true } : apiError(reply, 'invalid_input', refused.message);
      }
      const refusedThroughDoor = doorRefusal(op.name);
      if (refusedThroughDoor !== undefined) return apiError(reply, 'not_through_door', refusedThroughDoor);
      if (terminalOnly(op, input, services)) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
      if (changed !== undefined && !(body.data.decision === 'approve' && body.data.changed_seen === true)) {
        return apiError(
          reply,
          'invalid_input',
          `${describeTargetChange(changed)} Look at both values, then approve again; nothing changed.`,
        );
      }
      if (throughDoor && (await asksGoogle(op, input))) return apiError(reply, 'not_through_door', GOOGLE_ELSEWHERE);
      const typed = Object.entries(body.data.decision === 'approve' ? (body.data.keys ?? {}) : {});
      const asked = await approvalKeys(op, input);
      const unknown = typed.find(([name]) => !asked.some((field) => field.name === name));
      if (unknown !== undefined)
        return apiError(reply, 'invalid_input', `This change takes no key named ${unknown[0]}.`);
      const missing = asked.find((field) => field.required && !typed.some(([name]) => name === field.name));
      if (missing !== undefined) return apiError(reply, 'invalid_input', `Type the ${missing.label} first.`);
      const secrets = new Map(typed.map(([name, value]) => [name, Secret.of(value)] as const));
      if (isGmailConnect(op, input) && !(await connected(input))) {
        return startGmailConsent(request, reply, {
          id,
          callerId: caller.id,
          input,
          secrets,
          registered: body.data.decision === 'approve' && body.data.registered === true,
        });
      }
      const calendar = await calendarConsent(op, input);
      if (calendar !== undefined) {
        return startCalendarConsent(request, reply, {
          id,
          callerId: caller.id,
          calendar,
          secrets,
          registered: body.data.decision === 'approve' && body.data.registered === true,
        });
      }
      const result = await port.approve(id, caller.id, secrets.size > 0 ? { secrets } : {});
      if (!result.ok) return apiError(reply, 'invalid_input', result.message);
      // Somebody who reached the whole install goes on to what they just made.
      if (reachesAll(caller.receptionists, slugs)) {
        const now = (await services.listReceptionists(home)).map(({ slug }) => slug);
        extendWholeSessions(home, caller.id, now, SETUP_HELPER_SLUG);
      }
      return buildUntrustedEnvelope(op.output, result.output, {
        ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
      });
    } catch (error) {
      if (error instanceof OperationError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    } finally {
      deciding.delete(id);
    }
  });

  /**
   * Asks again for a change whose request ran out (PANT-3542): checked against today's settings, it becomes a
   * new pending approval that still needs approving. The old one is never applied.
   */
  async function askAgain(
    reply: FastifyReply,
    caller: { id: string; receptionists: readonly string[] },
    id: string,
    throughDoor: boolean,
  ) {
    const ranOut = (await port.ranOut()).find((one) => one.id === id);
    if (ranOut === undefined)
      return apiError(reply, 'invalid_input', 'It is not in Ran out: it was asked again already, or it is gone.');
    const op = ops.get(ranOut.operation);
    if (op === undefined) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!mayDecide(caller, ranOut, op, JSON.parse(ranOut.inputJson), slugs)) return apiError(reply, 'forbidden');
    if (throughDoor && Object.hasOwn(REFUSED_OPERATIONS, op.name))
      return apiError(reply, 'not_through_door', REFUSED_OPERATIONS[op.name]);
    if (deciding.has(id)) return apiError(reply, 'invalid_input', 'This is being asked again now.');
    deciding.add(id);
    try {
      const asked = await port.askAgain(id, caller.id);
      if (!asked.ok) return apiError(reply, 'invalid_input', asked.message);
      return {
        asked_again: true,
        id: asked.approval.id,
        summary: asked.approval.summary,
        expires_at: new Date(asked.approval.expiresAt).toISOString(),
      };
    } finally {
      deciding.delete(id);
    }
  }

  /**
   * Approves several pending approvals the same helper asked for with one button (PANT-3542). Each one must be
   * one the page could approve on its own with nothing more to type, see or consent to; otherwise nothing is
   * applied. Each is then applied and recorded on its own, and the answer says how each went.
   */
  async function approveAll(
    reply: FastifyReply,
    caller: { id: string; receptionists: readonly string[] },
    ids: readonly string[],
    throughDoor: boolean,
  ) {
    if (new Set(ids).size !== ids.length) return apiError(reply, 'invalid_input', 'An approval is ticked twice.');
    const open = await port.list();
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    const chosen: { pending: PendingApproval; op: AnyOperation }[] = [];
    for (const id of ids) {
      const pending = open.find((one) => one.id === id);
      if (pending === undefined)
        return apiError(reply, 'invalid_input', `${id} was already decided, or it ran out of time; nothing changed.`);
      const op = ops.get(pending.operation);
      const input: unknown = JSON.parse(pending.inputJson);
      if (op === undefined) return apiError(reply, 'forbidden', `${id}: ${ONLY_AT_THE_TERMINAL} Nothing changed.`);
      if (!mayDecide(caller, pending, op, input, slugs)) return apiError(reply, 'forbidden');
      if (throughDoor && Object.hasOwn(REFUSED_OPERATIONS, op.name))
        return apiError(reply, 'not_through_door', REFUSED_OPERATIONS[op.name]);
      if (terminalOnly(op, input, services))
        return apiError(reply, 'forbidden', `${id}: ${ONLY_AT_THE_TERMINAL} Nothing changed.`);
      if (
        (await approvalKeys(op, input)).length > 0 ||
        isGmailConnect(op, input) ||
        (await calendarConsent(op, input)) !== undefined
      ) {
        return apiError(
          reply,
          'invalid_input',
          `${id} needs more than a tick; approve it on its own. Nothing changed.`,
        );
      }
      const changed = await targetChangedSince(op, pending, { home, services });
      if (changed !== undefined) {
        return apiError(
          reply,
          'invalid_input',
          `${id}: ${describeTargetChange(changed)} Approve it on its own. Nothing changed.`,
        );
      }
      chosen.push({ pending, op });
    }
    const helpers = new Set(chosen.map(({ pending }) => pending.requester ?? null));
    if (helpers.size !== 1 || helpers.has(null)) {
      return apiError(
        reply,
        'invalid_input',
        'Only requests the same helper asked for are approved together; nothing changed.',
      );
    }
    const busy = ids.find((id) => deciding.has(id));
    if (busy !== undefined) return apiError(reply, 'invalid_input', `${busy} is being applied now; nothing changed.`);
    for (const id of ids) deciding.add(id);
    const results: { id: string; ok: boolean; message?: string }[] = [];
    try {
      for (const { pending } of chosen) {
        try {
          const result = await port.approve(pending.id, caller.id);
          results.push(
            result.ok ? { id: pending.id, ok: true } : { id: pending.id, ok: false, message: result.message },
          );
        } catch (error) {
          if (!(error instanceof OperationError)) throw error;
          results.push({ id: pending.id, ok: false, message: error.message });
        }
      }
    } finally {
      for (const id of ids) deciding.delete(id);
    }
    return { approved: results.filter((one) => one.ok).length, results };
  }

  /** True when approving it would send the person to Google's consent page. */
  async function asksGoogle(op: AnyOperation, input: unknown): Promise<boolean> {
    if (isGmailConnect(op, input)) return !(await connected(input));
    return (await calendarConsent(op, input)) !== undefined;
  }

  /** True when the receptionist already has this Gmail connection: approving it then asks Google nothing. */
  async function connected(input: { slug: string; adapter: string; account?: string }): Promise<boolean> {
    const read = await receptionistSettings(home, input.slug as Slug);
    const key = connectionKey({ id: input.adapter, account: input.account });
    return read.ok && (read.settings.document.channels ?? []).some((entry) => connectionKey(entry) === key);
  }

  /**
   * Where Google sends the person back for an approval looked at from this page, and what the person must do
   * first when Google would not accept it as it is: a loopback address works with a Desktop client as it is;
   * any other address must be registered for the client, or the change approved at the terminal.
   */
  function googleReturn(request: FastifyRequest, id: string, kind: ConsentKind, terminal = `cardea approve ${id}`) {
    const back = returnAddressOf(request, deps.policy);
    const host = back?.host;
    const redirectUri = back?.redirectUri;
    const ready = back?.ready === true;
    return {
      redirect_uri: redirectUri ?? null,
      host,
      ready,
      // Plain words for the page; nothing in them is secret.
      purpose: CONSENT_WORDS[kind].purpose,
      register: ready
        ? null
        : `Google sends you back only to an address your Google client lists. In Google Cloud, open your client (a Web application client), add ${redirectUri ?? 'this address'} under Authorised redirect URIs, save, then approve again here and say you registered it. Or open Cardea at http://127.0.0.1 on the computer it runs on and approve it there.`,
      terminal,
    };
  }

  /** The terminal's own way to the same calendar change: the wizard, which listens for Google itself. */
  function calendarWizard(calendar: CalendarConsent): string {
    return `cardea settings wizard ${calendar.slug} ${calendar.kind}`;
  }

  /** Approving Gmail in the page: checks what was typed, then sends the person to Google's consent page. */
  async function startGmailConsent(
    request: FastifyRequest,
    reply: FastifyReply,
    opts: {
      id: string;
      callerId: string;
      input: { settings?: Record<string, unknown> };
      secrets: Map<string, Secret>;
      registered: boolean;
    },
  ) {
    const clientSecret = opts.secrets.get(GOOGLE_CLIENT_SECRET);
    const typedId = opts.secrets.get(GMAIL_CLIENT_ID)?.reveal().trim();
    const settings = { ...(opts.input.settings ?? {}), ...(typedId === undefined ? {} : { client_id: typedId }) };
    const parsed = GmailSettings.safeParse(settings);
    if (clientSecret === undefined) return apiError(reply, 'invalid_input', 'Type the Google client secret first.');
    if (!parsed.success) {
      const badId = parsed.error.issues.some((issue) => issue.path[0] === 'client_id');
      return apiError(
        reply,
        'invalid_input',
        badId
          ? 'That client id does not look right: copy it again from Google Cloud. It ends in .apps.googleusercontent.com.'
          : 'This request does not say whose mail it is: ask again with operator and organisation in its settings.',
      );
    }
    const back = googleReturn(request, opts.id, 'gmail');
    if (back.redirect_uri === null || back.host === undefined) return apiError(reply, 'forbidden');
    if (!back.ready && !opts.registered) return apiError(reply, 'invalid_input', back.register ?? undefined);
    const typed = new Map(opts.secrets);
    typed.delete(GOOGLE_CLIENT_SECRET);
    if (typedId !== undefined) typed.set(GMAIL_CLIENT_ID, Secret.of(typedId));
    const url = consents.start({
      kind: 'gmail',
      approvalId: opts.id,
      callerId: opts.callerId,
      clientId: parsed.data.client_id,
      clientSecret,
      typed,
      redirectUri: back.redirect_uri,
      host: back.host,
      scopes: GMAIL_SCOPES,
      exact: true,
    });
    // The approval stays pending until Google's answer comes back; refused or cancelled, it can be tried again.
    return { consent_url: url };
  }

  /** Approving a Google calendar in the page (PANT-3414): checks what was typed, then sends the person to Google. */
  function startCalendarConsent(
    request: FastifyRequest,
    reply: FastifyReply,
    opts: {
      id: string;
      callerId: string;
      calendar: CalendarConsent;
      secrets: Map<string, Secret>;
      registered: boolean;
    },
  ) {
    const { calendar } = opts;
    const secretKey = adapterFieldKey(calendar.adapterId, GOOGLE_CLIENT_SECRET);
    const clientSecret = opts.secrets.get(secretKey);
    if (clientSecret === undefined) return apiError(reply, 'invalid_input', 'Type the Google client secret first.');
    if (calendar.clientId === undefined) {
      return apiError(
        reply,
        'invalid_input',
        `This change does not name a Google client id that looks right: ask again with ${adapterFieldKey(calendar.adapterId, BOOKING_GOOGLE_CLIENT_FIELD)} set to the client id from Google Cloud. It ends in .apps.googleusercontent.com.`,
      );
    }
    const back = googleReturn(request, opts.id, calendar.kind, calendarWizard(calendar));
    if (back.redirect_uri === null || back.host === undefined) return apiError(reply, 'forbidden');
    if (!back.ready && !opts.registered) return apiError(reply, 'invalid_input', back.register ?? undefined);
    const booking = calendar.kind === 'booking';
    const url = consents.start({
      kind: calendar.kind,
      approvalId: opts.id,
      callerId: opts.callerId,
      clientId: calendar.clientId,
      clientSecret,
      // The client secret too: the change stores it beside the grant.
      typed: new Map(opts.secrets),
      redirectUri: back.redirect_uri,
      host: back.host,
      // Reading asks for events only and takes a narrower answer as no; booking asks to manage calendars, nothing more.
      scopes: booking ? [GOOGLE_CONCIERGE_SCOPE] : [GOOGLE_SCOPE],
      exact: booking,
      ...(calendar.makeCalendar ? { makeCalendarFor: calendar.slug } : {}),
    });
    return { consent_url: url };
  }

  /** Makes the receptionist's own calendar in the concierge account with the grant Google just gave. */
  async function makeCalendar(
    slug: string,
    clientId: string,
    clientSecret: Secret,
    grant: Secret,
  ): Promise<{ ok: true; id: string; summary: string } | { ok: false; reason: string }> {
    const descriptor = services.wizard?.registry.get(BOOKING_GOOGLE_ID) as AdapterDescriptor<string> | undefined;
    if (descriptor === undefined) return { ok: false, reason: 'this build has no Google booking.' };
    try {
      const own = new Map([
        [GOOGLE_CLIENT_SECRET, clientSecret],
        [CALENDAR_GRANT_FIELD, grant],
      ]);
      const setup = (await descriptor.create(heldInMemory(slug, slug, own), { clientId })) as GoogleBookingSetup;
      const created = await setup.provision(grant, { signal: AbortSignal.timeout(20_000) });
      return { ok: true, id: created.id, summary: created.summary };
    } catch (error) {
      const known = error instanceof CalendarReadError || error instanceof BookingError;
      return { ok: false, reason: known ? error.message : 'Google did not answer as expected.' };
    }
  }

  // Google's answer (PANT-3413). Open: a page load from Google carries no session, so the single-use `state` handed
  // only to the session that approved is what speaks for it. The query is never logged (request logging is off and
  // the response line names the route only), and the page echoes nothing that came in.
  app.get(GOOGLE_RETURN_ROUTE, { config: RETURN_ROUTE }, async (request, reply) => {
    reply.headers(RETURN_HEADERS);
    const page = (status: number, ...lines: string[]) => reply.code(status).send(returnPage(lines));
    const query = (request.query ?? {}) as Record<string, unknown>;
    const state = typeof query.state === 'string' ? query.state : '';
    const consent = state === '' ? undefined : consents.take(state, validatedHost(request, deps.policy));
    if (consent === undefined) {
      return page(
        400,
        'Cardea was not waiting for this answer, or it came too late. Nothing changed.',
        'Go back to Cardea and approve the change again.',
      );
    }
    const words = CONSENT_WORDS[consent.kind];
    if (typeof query.error === 'string' || typeof query.code !== 'string' || query.code === '') {
      return page(
        400,
        `${words.failed}: Google says you did not allow it, or you cancelled. Nothing changed.`,
        `Go back to Cardea and ${words.again} when you are ready, and ${words.allow}.`,
      );
    }
    if (deciding.has(consent.approvalId)) return page(409, 'This is being applied now. Go back to Cardea.');
    deciding.add(consent.approvalId);
    try {
      let grant: Secret;
      try {
        grant = await redeemGrant({
          clientId: consent.clientId,
          clientSecret: consent.clientSecret,
          code: query.code,
          verifier: consent.verifier,
          redirectUri: consent.redirectUri,
          scopes: consent.scopes,
          exact: consent.exact,
          limits: deps.fetch === undefined ? {} : { fetchImpl: deps.fetch },
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        const problem = error instanceof CalendarGrantError ? error.problem : undefined;
        if (problem === 'too_much' || problem === 'not_enough') {
          const why = problem === 'too_much' ? 'Google gave more rights than Cardea asked for' : words.short;
          return page(
            400,
            `${words.failed}: ${why}. Cardea kept none of it, and nothing changed.`,
            `Go back to Cardea and ${words.again}, and ${words.allow}${problem === 'too_much' ? ' and nothing else' : ''}.`,
          );
        }
        if (consent.kind === 'google' || consent.kind === 'meet') {
          return page(
            400,
            `${words.failed}: Google did not accept the client secret or the return address ${consent.redirectUri}. Nothing changed.`,
            `In Google Cloud, open the client and check that ${consent.redirectUri} is listed under Authorised redirect URIs (a Web application client), or open Cardea at http://127.0.0.1 with a Desktop app client. A wrong secret is given again on the Google page in Cardea. Then ${words.again}.`,
          );
        }
        return page(
          400,
          `${words.failed}: ${words.short}, or did not accept the client id and secret. Nothing changed.`,
          `Go back to Cardea and ${words.again}. Check the client id and secret, and ${words.allow}.`,
        );
      }
      // The install's one Google sign-in (PANT-3661) is no approval: its own route says what is done with the grant.
      if (consent.finish !== undefined) {
        const out = await consent.finish(grant);
        return page(out.ok ? 200 : 400, ...out.lines);
      }
      const secrets = new Map(consent.typed);
      let done: string;
      if (consent.kind === 'gmail') {
        secrets.set(GOOGLE_CLIENT_SECRET, consent.clientSecret);
        secrets.set(GMAIL_GRANT, grant);
        done = 'Gmail is connected. It starts for you only; widen it to guests in Cardea when you are ready.';
      } else if (consent.kind === 'calendar') {
        secrets.set(adapterFieldKey(CALENDAR_GOOGLE_ID, CALENDAR_GRANT_FIELD), grant);
        done = 'The calendar is connected: Cardea reads its events from now on.';
      } else {
        secrets.set(adapterFieldKey(BOOKING_GOOGLE_ID, CALENDAR_GRANT_FIELD), grant);
        done = 'Booking on Google Calendar is set up.';
        if (consent.makeCalendarFor !== undefined) {
          const made = await makeCalendar(consent.makeCalendarFor, consent.clientId, consent.clientSecret, grant);
          if (!made.ok) {
            return page(
              400,
              `${words.failed}: Google gave the permission, but the receptionist's calendar could not be made: ${made.reason} Nothing changed in Cardea.`,
              `Go back to Cardea and ${words.again}.`,
            );
          }
          secrets.set(BOOKING_GOOGLE_MADE_CALENDAR, Secret.of(made.id));
          done = `Booking on Google Calendar is set up: Cardea made the calendar "${made.summary}" in the concierge account for ${consent.makeCalendarFor}.`;
        }
      }
      const result = await port.approve(consent.approvalId, consent.callerId, { secrets });
      if (!result.ok) return page(400, `${words.failed}: ${result.message}`);
      return page(200, done);
    } catch (error) {
      if (error instanceof OperationError) {
        return page(400, `${words.failed}: ${error.message}`, 'Go back to Cardea and approve it again.');
      }
      throw error;
    } finally {
      deciding.delete(consent.approvalId);
    }
  });

  app.post(MODEL_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const registry: Registry | undefined = services.wizard?.registry;
    if (registry === undefined || !hasRegistry(home)) return apiError(reply, 'unsupported_surface');
    const body = modelBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look like a key. Copy it again.');
    // One key for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if (!('adapter' in body.data)) return { providers: modelChoices(registry) };
    const chosen = chooseModel(registry, body.data.adapter, body.data.settings, new Set(Object.keys(body.data.keys)));
    if (!chosen.ok) return apiError(reply, 'invalid_input', chosen.message);
    await deps.saveModel(home, chosen.choice, new Map(Object.entries(body.data.keys)), 'api');
    const failure = await tryInstallModel(home, registry, deps.env, chosen.choice);
    return failure === undefined ? { stored: true, answers: true } : { stored: true, answers: false, problem: failure };
  });

  /** The adapter `slug` uses for `adapterId`, when it takes keys here: chosen, connected without an account, or a joiner. */
  async function adapterInUse(registry: Registry, slug: Slug, adapterId: string) {
    const adapter = registry.get(adapterId);
    // The company of a deep thinker (PANT-3537): its key only; the talking model's key keeps its own route.
    const deep = DEEP_ADAPTERS.includes(adapterId);
    if (adapter === undefined || adapter.id === FLAYR || (NOT_HERE.has(adapter.capability) && !deep)) return undefined;
    const read = await receptionistSettings(home, slug);
    if (!read.ok) return undefined;
    const { document } = read.settings;
    if (deep) {
      const front = document.adapters[adapter.capability];
      return front == null || front.id === adapter.id ? undefined : { adapter, settings: {} };
    }
    const chosen = document.adapters[adapter.capability];
    if (chosen?.id === adapter.id) return { adapter, settings: chosen.settings };
    // An assistant may speak with any speech provider of this build, whatever the receptionist's own is (PANT-3532).
    if (adapter.capability === 'tts') return { adapter, settings: {} };
    const channel = document.channels?.find((one) => one.id === adapter.id && one.account === undefined);
    if (channel !== undefined) return { adapter, settings: channel.settings };
    const joiner = meetingsOf(document).joiners.find((one) => one.id === adapter.id);
    if (joiner !== undefined) return { adapter, settings: joiner.settings };
    // Browser voice held beside the phone's runtime (the wizard's `local_voice` block): its speech key (PANT-3415).
    const local = document.response_rules[LOCAL_VOICE_RULE] as Record<string, unknown> | undefined;
    if (local?.version !== LOCAL_VOICE_RULE_VERSION || local.enabled !== true || local.adapter !== adapter.id) {
      return undefined;
    }
    const settings = typeof local.settings === 'object' && local.settings !== null ? local.settings : {};
    return { adapter, settings: settings as Record<string, unknown> };
  }

  // A key arrives here, is checked with the provider where the adapter can ask, and goes to the receptionist's
  // secret store. No answer holds it; a refused key stores nothing and says why, so it is typed again in place.
  app.post(KEY_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const flayrKey = flayrKeyBody.safeParse(request.body);
    if (flayrKey.success) return giveFlayrKey(caller, flayrKey.data, reply);
    const registry: Registry | undefined = services.wizard?.registry;
    if (registry === undefined) return apiError(reply, 'unsupported_surface');
    const body = keyBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look like a key. Copy it again.');
    const slug = body.data.receptionist;
    if (!caller.receptionists.includes(slug)) return apiError(reply, 'forbidden');
    const used = await adapterInUse(registry, slug, body.data.adapter);
    if (used === undefined) return apiError(reply, 'invalid_input', 'This receptionist takes no keys for that here.');
    const { adapter } = used;
    // A Google calendar's grant is never typed: it comes from Google's consent when the calendar is chosen.
    // LiveKit asks only the key of the speech provider it uses: OpenAI's, or your own server's (PANT-3460).
    const speechKey = adapter.id === LIVEKIT_RUNTIME_ID ? speechKeyOf(used.settings).name : undefined;
    const fields = keyFieldsOf(adapter).filter(
      (field) => !isGoogleGrant(adapter.id, field.name) && (speechKey === undefined || field.name === speechKey),
    );
    if (body.data.keys === undefined) return { adapter: adapter.id, title: adapter.title, keys: fields };
    const typed = Object.entries(body.data.keys);
    const named = new Set(fields.map((field) => field.name));
    const unknown = typed.find(([name]) => !named.has(name));
    if (unknown !== undefined)
      return apiError(reply, 'invalid_input', `${adapter.title} takes no key named ${unknown[0]}.`);
    if (typed.length === 0) return apiError(reply, 'invalid_input', 'Type the key first.');
    let checked = false;
    let note: string | undefined;
    // The guide checks an OpenAI key; your own speech server's key is not sent to OpenAI.
    if (adapter.guide !== undefined && speechKey !== SPEECH_SERVER_KEY_SECRET) {
      const known = Object.fromEntries(
        Object.entries(used.settings).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
      const result = await checkGuide(adapter.guide, { ...known, ...body.data.keys }, deps.fetch);
      // A refused key is typed again; a provider that could not be asked (redo 0) does not stop the person.
      if (result?.ok === false && result.redo > 0) {
        return apiError(reply, 'invalid_input', checkFailureLines(adapter.guide, result).join(' '));
      }
      checked = result?.ok === true;
      if (result?.ok === false) note = result.reason;
    }
    try {
      await deps.saveKeys(home, slug, adapter.id, new Map(typed));
    } catch {
      // The store's own message is not passed on: it is about the value.
      return apiError(reply, 'invalid_input', 'That key cannot be kept: it holds a character a key never has.');
    }
    return note === undefined ? { stored: true, checked } : { stored: true, checked, note };
  });

  // A pasted Flayr key is tried with one read and stored as the install's one Flayr key; a refused key stores
  // nothing. No answer holds it.
  async function giveFlayrKey(
    caller: { receptionists: readonly string[] },
    body: z.infer<typeof flayrKeyBody>,
    reply: FastifyReply,
  ) {
    // One account for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    try {
      const result = await connectFlayrKey(home, body.keys[FLAYR_KEY], { wide: body.wide === true });
      if (result.stored) {
        // A link in progress would store its own key over this one.
        flayrLink?.stop.abort();
        flayrLink = undefined;
      }
      return result;
    } catch (error) {
      if (error instanceof FlayrKeyError) return apiError(reply, 'invalid_input', error.message);
      // The store's own message is not passed on: it is about the value.
      return apiError(reply, 'invalid_input', 'That key cannot be kept: it holds a character a key never has.');
    }
  }

  // The key goes from Flayr to the install's secret store inside the poll; no answer here holds it.
  app.post(FLAYR_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = flayrBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    // One account for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if ('id' in body.data) {
      if (flayrLink?.id !== body.data.id) return apiError(reply, 'invalid_input', 'This link ended. Start again.');
      return { state: flayrLink.state };
    }
    flayrLink?.stop.abort();
    flayrLink = undefined;
    let grant: Awaited<ReturnType<typeof startFlayrLink>>;
    try {
      grant = await startFlayrLink(home);
    } catch (error) {
      if (error instanceof FlayrLinkError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    }
    const link = {
      id: randomBytes(18).toString('base64url'),
      state: 'waiting' as FlayrLinkState,
      stop: new AbortController(),
    };
    flayrLink = link;
    pollFlayrLink(home, grant, stoppableClock(link.stop.signal), link.stop.signal).then(
      (end) => {
        link.state = end;
      },
      () => {
        link.state = 'failed';
      },
    );
    return {
      id: link.id,
      user_code: grant.code.user_code,
      verification_uri: grant.code.verification_uri,
      verification_uri_complete: grant.code.verification_uri_complete,
      expires_at: new Date(grant.code.expires_at).toISOString(),
    };
  });
}
