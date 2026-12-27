// Connecting the calendar people book on, by a person in the signed-in browser: Cal.com or Calendly (D49, D110).
// The key is tried by asking the account for its event types, the person picks the one callers are offered and sees
// the next free times the provider really gives, and only then anything is stored. Trust rules:
// - only a browser session that may write, from a page of this listener, and only for receptionists it reaches. It
//   is not an operation, so an API token, the operator token and MCP have no form of it;
// - the key stays in this process while the person chooses (ten minutes at most, this session only), then goes to
//   the secret store of each receptionist it is for; it is in no answer, log line or audit row;
// - an account another receptionist already uses can be used again without typing its key, by a session that
//   reaches both; the key itself is never shown;
// - names, pages and times from the account are the provider's data: they are returned as `untrusted`;
// - connecting changes where times come from, never who may book: every request still waits for the operator's yes.
// Hours, breaks and days off are the provider's: Cardea offers only the times the provider lists.
import { randomBytes } from 'node:crypto';
import { type AdapterDescriptor, Secret, secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BOOKING_CALCOM_ID } from '../../adapters/booking/calcom/settings.js';
import { BOOKING_CALENDLY_ID } from '../../adapters/booking/calendly/settings.js';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import { BOOKING_CAPABILITY } from '../../capabilities.js';
import { type BookingAdapter, BookingError, type BookingEventType } from '../../contracts/booking.js';
import type { HomePath } from '../../home/resolve.js';
import { machineTimeZone } from '../../meetings/chat/time.js';
import { slugField } from '../../operations/ops/fields.js';
import type { ChangeBy, OperationServices } from '../../operations/types.js';
import { bookingOf } from '../../settings/schema.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { heldInMemory } from '../../wizard/booking-event.js';
import { adapterChoiceKey, adapterFieldKey } from '../../wizard/plan.js';
import { type KeyField, keyFieldsOf } from '../../wizard/secret-fields.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { keyValue, signedInPerson } from './person-route.js';

export const BOOKING_ROUTE = '/api/v1/ui/booking';

/** The booking accounts connected here. Google's needs its consent page and keeps its own way (person-route.ts). */
const PROVIDERS = [
  { id: 'calcom', adapter: BOOKING_CALCOM_ID, title: 'Cal.com' },
  { id: 'calendly', adapter: BOOKING_CALENDLY_ID, title: 'Calendly' },
] as const;
type Provider = (typeof PROVIDERS)[number];
const providerField = z.enum(['calcom', 'calendly']);

/** How long a tried key waits for the choice of an event type. */
const TRIED_MS = 10 * 60_000;
const TRIED_MOST = 20;
const ASK_LIMIT_MS = 15_000;
/** How far ahead the page looks for free times to show, and how many it shows. */
const LOOK_AHEAD_MS = 14 * 24 * 60 * 60_000;
const TIMES_SHOWN = 6;
const EVENTS_MOST = 100;
const ALSO_MOST = 32;

const zoneField = z
  .string()
  .max(80)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  });
const triedField = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const eventField = z.string().regex(/^[!-~]{1,128}$/);

const body = z.union([
  z.strictObject({ receptionist: slugField }),
  z.strictObject({
    receptionist: slugField,
    provider: providerField,
    key: keyValue,
    /** The address of the operator's own Cal.com server, when they run one. */
    server: z.string().trim().max(300).optional(),
    paid_plan: z.boolean().optional(),
  }),
  /** The account another receptionist, or this one, already uses. */
  z.strictObject({ receptionist: slugField, same_as: slugField }),
  z.strictObject({ receptionist: slugField, tried: triedField, event: eventField, time_zone: zoneField }),
  z.strictObject({
    receptionist: slugField,
    tried: triedField,
    event: eventField,
    time_zone: zoneField,
    connect: z.literal(true),
    also: z.array(slugField).max(ALSO_MOST).default([]),
  }),
]);

interface Tried {
  callerId: string;
  at: number;
  provider: Provider;
  key: Secret;
  settings: Record<string, string | boolean>;
  events: BookingEventType[];
}

export interface BookingRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  services: OperationServices;
  now?: () => number;
}

class BookingRefusal extends Error {}

/** Why the provider did not answer, in words that say what to do next. */
function refusal(provider: Provider, error: unknown): BookingRefusal {
  const reason = error instanceof BookingError ? error.reason : undefined;
  if (reason === 'unauthorised') {
    return new BookingRefusal(
      provider.id === 'calcom'
        ? 'Cal.com did not accept that key. Copy the whole key again, or make a new one, and paste it here.'
        : 'Calendly did not accept that token. Copy it again, or make a new one with every permission ticked, and paste it here.',
    );
  }
  if (reason === 'insecure_url') return new BookingRefusal('The address of your Cal.com must start with https://.');
  if (reason === 'private_address') {
    return new BookingRefusal(
      'That address is on a private network. A Cal.com there is connected at the machine that runs Cardea.',
    );
  }
  return new BookingRefusal(`${provider.title} did not answer as expected. Nothing was saved. Try again in a minute.`);
}

export function registerBookingRoute(app: FastifyInstance, deps: BookingRouteDeps): void {
  const { home, services } = deps;
  const now = deps.now ?? Date.now;
  /** Keys that worked, waiting for the choice of an event type. In memory only. */
  const tried = new Map<string, Tried>();
  const busy = new Set<string>();
  app.addHook('onClose', async () => tried.clear());

  const descriptorOf = (provider: Provider) =>
    services.wizard?.registry.get(provider.adapter) as AdapterDescriptor<string> | undefined;

  const secretNameOf = (provider: Provider): string => {
    const field = descriptorOf(provider);
    const name = field === undefined ? undefined : keyFieldsOf(field)[0]?.name;
    if (name === undefined) throw new BookingRefusal(`This Cardea has no ${provider.title}.`);
    return name;
  };

  async function open(one: Pick<Tried, 'provider' | 'key' | 'settings'>): Promise<BookingAdapter> {
    const descriptor = descriptorOf(one.provider);
    if (descriptor === undefined) throw new BookingRefusal(`This Cardea has no ${one.provider.title}.`);
    const scope = heldInMemory('setup', 'setup', new Map([[secretNameOf(one.provider), one.key]]));
    return (await descriptor.create(scope, one.settings)) as BookingAdapter;
  }

  async function connectionOf(slug: Slug) {
    const read = await receptionistSettings(home, slug);
    if (!read.ok) return undefined;
    const { document } = read.settings;
    const chosen = document.adapters[BOOKING_CAPABILITY];
    if (chosen == null) return undefined;
    const { event_type, time_zone } = bookingOf(document);
    return {
      provider: PROVIDERS.find((one) => one.adapter === chosen.id),
      adapter: chosen.id,
      settings: chosen.settings as Record<string, string | boolean>,
      event_type,
      time_zone,
    };
  }

  const keyOf = (slug: Slug, provider: Provider) =>
    createLocalSecretBackend({ home, env: {} }).read(secretKey(slug, provider.adapter, secretNameOf(provider)));

  /** What the page starts from: what is connected, the accounts to choose from, and the ones in use already. */
  async function view(slug: Slug, reach: readonly string[]) {
    const mine = await connectionOf(slug);
    const accounts: { receptionist: string; provider: string; title: string }[] = [];
    for (const row of await services.listReceptionists(home)) {
      if (!reach.includes(row.slug)) continue;
      const theirs = row.slug === slug ? mine : await connectionOf(row.slug as Slug);
      if (theirs?.provider === undefined || (await keyOf(row.slug as Slug, theirs.provider)) === undefined) continue;
      accounts.push({ receptionist: row.slug, provider: theirs.provider.id, title: theirs.provider.title });
    }
    return {
      connected:
        mine === undefined
          ? null
          : {
              provider: mine.provider?.id ?? null,
              title: services.wizard?.registry.get(mine.adapter)?.title ?? mine.adapter,
              event: mine.event_type ?? null,
              time_zone: mine.time_zone,
            },
      providers: PROVIDERS.flatMap((one) => {
        const descriptor = descriptorOf(one);
        if (descriptor === undefined) return [];
        const [field] = keyFieldsOf(descriptor) as [KeyField];
        return [
          {
            id: one.id,
            title: one.title,
            key: field,
            steps: (descriptor.guide?.steps ?? []).map(({ text, url }) => ({ text, ...(url ? { url } : {}) })),
            cost: descriptor.guide?.cost ?? null,
          },
        ];
      }),
      accounts,
      time_zone: machineTimeZone(),
    };
  }

  /** Asks the account what it offers. The key works from here on, and waits in memory for the choice. */
  async function tryAccount(callerId: string, one: Pick<Tried, 'provider' | 'key' | 'settings'>) {
    const signal = AbortSignal.timeout(ASK_LIMIT_MS);
    let events: BookingEventType[];
    let account: Awaited<ReturnType<NonNullable<BookingAdapter['account']>>> = {};
    try {
      const adapter = await open(one);
      events = (await adapter.eventTypes(signal)).filter(({ id }) => eventField.safeParse(id).success);
      // Its hours are only shown: an account that will not tell them can be connected all the same.
      account = (await adapter.account?.(signal).catch(() => ({}))) ?? {};
    } catch (error) {
      if (error instanceof BookingRefusal) throw error;
      throw refusal(one.provider, error);
    }
    if (events.length === 0) {
      throw new BookingRefusal(
        `The key works, but this ${one.provider.title} account has no free event type yet. Make one there (for example a 30 minute call), then press Try again.`,
      );
    }
    for (const [id, old] of tried) if (now() - old.at > TRIED_MS) tried.delete(id);
    while (tried.size >= TRIED_MOST) tried.delete(tried.keys().next().value as string);
    const id = randomBytes(18).toString('base64url');
    tried.set(id, { ...one, callerId, at: now(), events });
    const zone = zoneField.safeParse(account.timeZone);
    return {
      tried: id,
      provider: one.provider.id,
      time_zone: zone.success ? zone.data : machineTimeZone(),
      untrusted: {
        events: events.slice(0, EVENTS_MOST).map((event) => ({
          id: event.id,
          title: event.title.slice(0, 120),
          minutes: event.lengthMinutes,
          page: event.url ?? null,
        })),
        hours: (account.hours ?? []).slice(0, 14).map(({ days, from, to }) => ({
          days: days.slice(0, 7).map((day) => day.slice(0, 12)),
          from: from.slice(0, 5),
          to: to.slice(0, 5),
        })),
      },
    };
  }

  function waiting(callerId: string, id: string, event: string): Tried {
    const one = tried.get(id);
    if (one === undefined || one.callerId !== callerId || now() - one.at > TRIED_MS) {
      throw new BookingRefusal('This page waited too long, so the key was forgotten. Paste it again.');
    }
    if (!one.events.some((known) => known.id === event)) throw new BookingRefusal('Choose an event type in the list.');
    return one;
  }

  /** The event type can be booked by a caller, and the next free times the provider gives for it. */
  async function nextTimes(one: Tried, event: string, timeZone: string) {
    const signal = AbortSignal.timeout(ASK_LIMIT_MS);
    try {
      const adapter = await open(one);
      const usable = await adapter.checkEventType?.(event, signal);
      if (usable?.ok === false) throw new BookingRefusal(usable.reason);
      const from = new Date(now());
      const to = new Date(now() + LOOK_AHEAD_MS);
      const slots = await adapter.slots(
        { eventTypeId: event, from: from.toISOString(), to: to.toISOString(), timeZone },
        signal,
      );
      return { times: slots.slice(0, TIMES_SHOWN).map(({ start }) => start) };
    } catch (error) {
      if (error instanceof BookingRefusal) throw error;
      throw refusal(one.provider, error);
    }
  }

  async function connect(slug: Slug, one: Tried, event: string, timeZone: string): Promise<void> {
    const { provider } = one;
    // The person at the signed-in browser confirms this, as an approval there does (D110).
    const by: ChangeBy = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' };
    const settings = Object.entries(one.settings).map(([name, value]) => [
      adapterFieldKey(provider.adapter, name),
      value,
    ]);
    if (services.chooseBooking === undefined) throw new BookingRefusal('A calendar cannot be connected here.');
    const result = await services.chooseBooking(home, {
      slug,
      capability: BOOKING_CAPABILITY,
      answers: {
        [adapterChoiceKey(BOOKING_CAPABILITY)]: provider.adapter,
        ...Object.fromEntries(settings),
        'booking.time_zone': timeZone,
        'booking.event_type': event,
      },
      secrets: new Map([[adapterFieldKey(provider.adapter, secretNameOf(provider)), one.key]]),
      by,
    });
    if (!result.ok) throw new BookingRefusal(result.reason);
  }

  app.post(BOOKING_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    if (services.wizard === undefined) return apiError(reply, 'unsupported_surface');
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input', 'That does not look right. Check it and try again.');
    const ask = parsed.data;
    const slug = ask.receptionist as Slug;
    const reaches = (one: string) => caller.receptionists.includes(one);
    if (!reaches(slug)) return apiError(reply, 'forbidden');
    try {
      if ('provider' in ask) {
        const provider = PROVIDERS.find((one) => one.id === ask.provider) as Provider;
        const settings: Tried['settings'] =
          provider.id === 'calcom'
            ? ask.server
              ? { baseUrl: ask.server }
              : {}
            : { plan: ask.paid_plan === true ? 'paid' : 'free' };
        return await tryAccount(caller.id, { provider, key: Secret.of(ask.key), settings });
      }
      if ('same_as' in ask) {
        if (!reaches(ask.same_as)) return apiError(reply, 'forbidden');
        const theirs = await connectionOf(ask.same_as as Slug);
        const key = theirs?.provider && (await keyOf(ask.same_as as Slug, theirs.provider));
        if (!theirs?.provider || !key) throw new BookingRefusal('That account is not connected any more.');
        return await tryAccount(caller.id, {
          provider: theirs.provider,
          key: Secret.of(key),
          settings: theirs.settings,
        });
      }
      if (!('tried' in ask)) return await view(slug, caller.receptionists);
      const one = waiting(caller.id, ask.tried, ask.event);
      if (!('connect' in ask)) return await nextTimes(one, ask.event, ask.time_zone);
      const all = [...new Set([slug, ...(ask.also as Slug[])])];
      if (!all.every(reaches)) return apiError(reply, 'forbidden');
      if (all.some((each) => busy.has(each))) throw new BookingRefusal('This is being done now. Wait a moment.');
      for (const each of all) busy.add(each);
      const connected: string[] = [];
      try {
        for (const each of all) {
          await connect(each, one, ask.event, ask.time_zone);
          connected.push(each);
        }
      } catch (error) {
        if (!(error instanceof BookingRefusal) || connected.length === 0) throw error;
        throw new BookingRefusal(`Connected for ${connected.join(', ')}. The next one was not: ${error.message}`);
      } finally {
        for (const each of all) busy.delete(each);
      }
      tried.delete(ask.tried);
      return { connected };
    } catch (error) {
      if (error instanceof BookingRefusal) return apiError(reply, 'invalid_input', error.message);
      throw error;
    }
  });
}
