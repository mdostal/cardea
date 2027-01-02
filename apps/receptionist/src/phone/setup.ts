// Finishes a receptionist's phone setup (s1-wizard-e2e): the staged effects of wizard/actions.ts
// over one opened home, with the result kept in the receptionist's own file. Setup calls it right
// after apply; `cardea settings wizard <slug> phone` calls it again, from what was kept, when the
// first run could not finish. Either way a number is bought at most once.
import { type NumberOffer, type NumbersAdapter, NumbersError, type OwnedNumber } from '../contracts/numbers.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import type { ChangeBy } from '../operations/types.js';
import { createRouteBindings, type RouteBindings } from '../public/binding.js';
import { receptionistSettings } from '../settings/service.js';
import { numbersRefusal } from '../settings/standing.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { LINK_REMOVED, REMOVED_PROVIDER } from '../tunnel/port.js';
import { runPhoneEffects } from '../wizard/actions.js';
import type { PhoneIntent } from '../wizard/steps/phone.js';
import { bindPhoneNumber, voiceWebhookUrl } from './bind.js';
import { type CompanyFact, companyArea } from './company-area.js';
import { addExistingNumber, ExistingNumberRefusal, verifyCommand } from './existing-numbers.js';
import { addLine, byNumber, importLines, markBound, markFallback, markNameLookup, type PhoneEntry } from './lines.js';
import { lookForNumbers, type NumberLook, type NumberSearch, offerNow } from './look.js';
import { type PhoneSetupState, readPhoneSetup, writePhoneSetup } from './setup-state.js';
import { TUNNEL_PROVIDER_KEY } from './start-hook.js';
import { PUBLIC_BASE_URL_KEY } from './stored.js';

export interface PhoneSetupCore {
  /** The public entries of a receptionist's knowledge: where the company is, for the first look at numbers. */
  facts?(home: HomePath, slug: Slug): Promise<readonly CompanyFact[]>;
  /** Opens a home with its resolver over stored settings; supplied by the composition root. */
  open(home: HomePath): HomeRuntime;
  /** Merges `patch` into the settings of the adapter a receptionist has for `capability`. */
  patchAdapter(
    home: HomePath,
    input: { slug: Slug; capability: string; patch: Record<string, unknown> },
    by: ChangeBy,
  ): Promise<void>;
  /** Writes one install-level setting (such as `public_base_url`) through the settings service. */
  setInstall(home: HomePath, key: string, value: string, by: ChangeBy): Promise<void>;
}

export interface PhoneSetupOutcome {
  /** `none`: this receptionist has no phone path to set up. */
  state: 'ready' | 'pending' | 'none';
  lines: string[];
  /** Why it is pending. */
  reason?: string;
  /** The number is not on sale any more. Nothing was bought. */
  gone?: boolean;
}

export interface PhoneSetup {
  /**
   * Another number for a receptionist whose phone company is connected: one the account owns, or `offer` bought
   * now. Written down at once, so a repeat finds it and never buys a second time.
   */
  additional(home: HomePath, slug: Slug, e164: string, offer?: NumberOffer): Promise<{ how: 'owned' | 'bought' }>;
  /** Gives the phone company this install's address for one number. False when a start of Cardea has to do it. */
  point(home: HomePath, e164: string): Promise<boolean>;
  /** Keeps `intent` as pending without touching the carrier, for a run that may not carry it out. */
  defer(home: HomePath, slug: Slug, intent: PhoneIntent, reason: string): Promise<void>;
  /** Runs the effects for `intent`, or for the intent kept from an earlier run when none is given. */
  finish(home: HomePath, slug: Slug, by: ChangeBy, intent?: PhoneIntent): Promise<PhoneSetupOutcome>;
  /** Lists numbers on offer to the receptionist's carrier account. Read-only at the carrier. */
  search(home: HomePath, slug: Slug, query: NumberSearch): Promise<NumberLook>;
  /**
   * Gives the receptionist the number `e164`: the one it already has, one the account owns, or a
   * purchase of it. The number is stored at once, so a repeat never buys it again.
   */
  buy(home: HomePath, slug: Slug, wanted: { e164: string; country: string }, by: ChangeBy): Promise<NumberBought>;
  /** Binds the receptionist's stored number to the stored public address, or leaves it to `cardea start`. */
  bind(home: HomePath, slug: Slug): Promise<NumberBound>;
  /** The receptionist's own number and numbers adapter id, as far as they are set up. */
  line(home: HomePath, slug: Slug): Promise<{ adapterId?: string; e164?: string }>;
  /** What was asked for and how it stands, as the last setup run kept it. */
  asked(home: HomePath, slug: Slug): Promise<PhoneSetupState | undefined>;
  /** The carrier account, the numbers it owns and, with a query, the numbers on offer. Read-only at the carrier. */
  look(home: HomePath, slug: Slug, query?: NumberSearch): Promise<PhoneLook>;
  /** The offer of exactly `e164` now, or undefined when it is not on sale (any more). Read-only at the carrier. */
  offer(home: HomePath, slug: Slug, country: string, e164: string): Promise<NumberOffer | undefined>;
  /** Whether the receptionist's carrier account owns `e164`. */
  carrierOwns(home: HomePath, slug: Slug, e164: string): Promise<boolean>;
  /**
   * Has the phone company of `e164` look up each caller's registered name (CNAM), or stop (PANT-3641), then notes it.
   * Throws a NumbersError when the phone company offers no way to, or refused.
   */
  nameLookup(home: HomePath, e164: string, on: boolean): Promise<void>;
  /**
   * Gives the phone company of `e164` an https address of the operator's own for when Cardea cannot be reached, with
   * the answer address, or takes it away (null), then notes it (PANT-3654). Throws a NumbersError when it offers none.
   */
  fallback(home: HomePath, e164: string, url: string | null): Promise<void>;
}

/** What a person picks a number from (PANT-3453). */
export interface PhoneLook {
  account: string;
  trial: boolean;
  owned: string[];
  /** The numbers on offer, when a search was asked for. */
  found?: NumberLook;
  /** The carrier publishes no prices, so an offer without one is not a free number. */
  pricesOnRequest: boolean;
}

/** `kept`: the receptionist already had this number; `owned`: the account had it; `bought`: purchased now. */
export interface NumberBought {
  e164: string;
  how: 'kept' | 'owned' | 'bought';
  /** The monthly price the carrier reported for a purchase, when it reported one. */
  monthlyPrice?: { amount: string; currency: string };
}

/** `now`: the carrier points the number at the stored address; `at_start`: `cardea start` binds it. */
export interface NumberBound {
  e164: string;
  bound: 'now' | 'at_start';
}

/** Why a number's phone company cannot look up callers' names for Cardea. */
/** Said where the phone company takes no address for when Cardea cannot be reached (PANT-3654). */
export const FALLBACK_UNSUPPORTED =
  'Cardea gives an address for when it cannot be reached to Plivo only so far. Nothing was changed.';

export const NAME_LOOKUP_UNSUPPORTED =
  "Cardea can turn on the caller's registered name only with Plivo or Twilio. Nothing was changed.";

interface NumbersSession {
  receptionistId: string;
  numbers: NumbersAdapter;
  stored: OwnedNumber | undefined;
  system: Awaited<ReturnType<typeof openSystemStore>>;
}

export function createPhoneSetup(core: PhoneSetupCore): PhoneSetup {
  /** Opens one receptionist's numbers adapter over `home`; throws a NumbersError naming the fix. */
  async function withNumbers<T>(home: HomePath, slug: Slug, run: (session: NumbersSession) => Promise<T>): Promise<T> {
    const system = await openSystemStore(home);
    const runtime = core.open(home);
    try {
      const row = await system.getReceptionist(slug);
      if (row === undefined)
        throw new NumbersError('invalid', `no receptionist ${slug}; check cardea receptionist list`);
      const numbers = await runtime.resolver.get(slug, 'numbers');
      if (!numbers.ok) {
        throw new NumbersError(
          'invalid',
          `${slug} has no carrier set up for numbers; run cardea settings wizard ${slug} phone after choosing one in the setup wizard.`,
        );
      }
      const settings = ((await runtime.choose(slug, 'numbers'))?.settings ?? {}) as Record<string, unknown>;
      const stored =
        typeof settings.numberId === 'string' && typeof settings.e164 === 'string'
          ? { numberId: settings.numberId, e164: settings.e164 }
          : undefined;
      return await run({ receptionistId: row.id, numbers: numbers.instance as NumbersAdapter, stored, system });
    } finally {
      await runtime.close();
      await system.close();
    }
  }

  const saveNumber = async (home: HomePath, slug: Slug, number: OwnedNumber, by: ChangeBy): Promise<void> => {
    await core.patchAdapter(
      home,
      { slug, capability: 'numbers', patch: { numberId: number.numberId, e164: number.e164 } },
      by,
    );
    await core.patchAdapter(home, { slug, capability: 'channel', patch: { numberE164: number.e164 } }, by);
  };

  /** One number reaches one receptionist: a number another one here answers, or holds, is not given again. */
  const refuseTaken = async (home: HomePath, slug: Slug, e164: string): Promise<void> => {
    const line = await byNumber(home, e164);
    if (line?.target && (line.target !== slug || line.account !== slug)) {
      throw new NumbersError(
        'invalid',
        `${line.target} answers that number already. Move it instead. Nothing was bought.`,
      );
    }
  };

  /** The route of a number of this receptionist, wherever its calls go now; else the receptionist's own. */
  const routeOf = (home: HomePath, bindings: RouteBindings, e164: () => string | undefined) => ({
    async bindRoute(...input: Parameters<RouteBindings['bindRoute']>) {
      const binding = await bindings.bindRoute(...input);
      const number = e164();
      const line = number === undefined ? undefined : await byNumber(home, number);
      return line === undefined ? binding : { ...binding, routeId: line.route };
    },
  });

  /** The public address the phone company is given now, or the refusal that keeps this copy from taking numbers. */
  const addressOf = async (home: HomePath, line: PhoneEntry) => {
    const system = await openSystemStore(home);
    const { install, refusal } = await (async () => {
      const stored = await system.installSettings();
      const account = await system.getReceptionist(line.account);
      return { install: stored, refusal: account === undefined ? undefined : numbersRefusal(stored, account.id) };
    })().finally(() => system.close());
    // The changing link of versions before 0.1.3 is gone (D264): what is stored for it leads nowhere, and the line says so.
    if (install[TUNNEL_PROVIDER_KEY] === REMOVED_PROVIDER)
      return { address: undefined, refusal: refusal ?? LINK_REMOVED };
    return { address: install[PUBLIC_BASE_URL_KEY], refusal };
  };

  const point = async (home: HomePath, e164: string): Promise<boolean> => {
    const line = await byNumber(home, e164);
    if (!line?.target || line.channel === 'channel.phone-sip') return false;
    const { address, refusal } = await addressOf(home, line);
    if (refusal !== undefined) {
      await markBound(home, line.route, false, refusal);
      return false;
    }
    if (address === undefined) return false;
    try {
      await withNumbers(home, line.account, ({ numbers }) =>
        numbers.bind(line.provider_id, {
          voiceUrl: voiceWebhookUrl(address, line.route),
          ...(line.fallback_url ? { fallbackUrl: line.fallback_url } : {}),
        }),
      );
      await markBound(home, line.route, true);
      return true;
    } catch (error) {
      if (!(error instanceof NumbersError)) throw error;
      await markBound(home, line.route, false, error.message);
      return false;
    }
  };

  // An entry that cannot be read costs the head start, not the search.
  const area = (home: HomePath, slug: Slug) => async () =>
    companyArea((await core.facts?.(home, slug).catch(() => [])) ?? []);

  return {
    async additional(home, slug, e164, offer) {
      await importLines(home);
      await refuseTaken(home, slug, e164);
      const got = await withNumbers(home, slug, async ({ numbers }) => {
        const carrier = await receptionistSettings(home, slug);
        const adapters = carrier.ok ? carrier.settings.document.adapters : undefined;
        if (!adapters?.numbers || !adapters.channel?.id.startsWith('channel.phone-')) {
          throw new NumbersError('invalid', 'Connect a phone company first.');
        }
        const owned = (await numbers.list()).find((one) => one.e164 === e164);
        if (owned === undefined && offer?.e164 !== e164) {
          throw new NumbersError('not_found', 'That number is not on offer; search again and choose another.');
        }
        const number = owned ?? (await numbers.buy((offer as NumberOffer).offerId, { e164 }));
        await addLine(home, {
          account: slug,
          carrier: adapters.numbers.id,
          channel: adapters.channel.id,
          number: number.e164,
          id: number.numberId,
        });
        return { how: owned === undefined ? ('bought' as const) : ('owned' as const) };
      });
      await point(home, e164);
      return got;
    },
    point,
    async search(home, slug, query) {
      return withNumbers(home, slug, ({ numbers }) => lookForNumbers(numbers, query, area(home, slug)));
    },
    async offer(home, slug, country, e164) {
      return withNumbers(home, slug, ({ numbers }) => offerNow(numbers, country, e164));
    },
    async buy(home, slug, { e164, country }, by) {
      await refuseTaken(home, slug, e164);
      const found = await withNumbers(home, slug, async ({ numbers, stored }) => {
        if (stored !== undefined) {
          if (stored.e164 !== e164) {
            throw new NumbersError(
              'invalid',
              `${slug} already has a number; a second one is not bought. Change it with cardea settings adapter ${slug} numbers.`,
            );
          }
          return { number: stored, result: { e164, how: 'kept' } as NumberBought, save: false };
        }
        const owned = (await numbers.list()).find((number) => number.e164 === e164);
        if (owned !== undefined) return { number: owned, result: { e164, how: 'owned' } as NumberBought, save: true };
        // Bought only when it is on offer under exactly this number; the number itself is the confirmation.
        const offer = await offerNow(numbers, country, e164);
        if (offer === undefined) {
          throw new NumbersError('not_found', 'That number is not on offer; search again and choose another.');
        }
        const number = await numbers.buy(offer.offerId, { e164 });
        const result: NumberBought = { e164, how: 'bought' };
        if (offer.monthlyPrice !== undefined) result.monthlyPrice = { ...offer.monthlyPrice };
        return { number, result, save: true };
      });
      // Stored at once, so a repeat finds it and never buys a second time.
      if (found.save) await saveNumber(home, slug, found.number, by);
      return found.result;
    },
    async bind(home, slug) {
      return withNumbers(home, slug, async ({ numbers, stored, system, receptionistId }) => {
        if (stored === undefined) {
          throw new NumbersError(
            'invalid',
            `${slug} has no number to bind yet; run cardea settings wizard ${slug} phone first.`,
          );
        }
        const refusal = numbersRefusal(await system.installSettings(), receptionistId);
        if (refusal !== undefined) throw new NumbersError('invalid', refusal);
        // What a version before 0.1.3 stored for the changing link leads nowhere: no number is pointed at it (D264).
        if ((await system.installSettings())[TUNNEL_PROVIDER_KEY] === REMOVED_PROVIDER) {
          throw new NumbersError('invalid', LINK_REMOVED);
        }
        const bindings = routeOf(home, createRouteBindings(system), () => stored.e164);
        const publicBaseUrl = (await system.installSettings())[PUBLIC_BASE_URL_KEY];
        if (publicBaseUrl === undefined) {
          // The route exists now; the address is known, and bound, when the service starts.
          await bindings.bindRoute({ receptionistId }, numbers.channelId ?? 'channel.phone-twilio');
          return { e164: stored.e164, bound: 'at_start' };
        }
        await bindPhoneNumber({ bindings, numbers }, { receptionistId, numberId: stored.numberId, publicBaseUrl });
        return { e164: stored.e164, bound: 'now' };
      });
    },
    async line(home, slug) {
      const runtime = core.open(home);
      try {
        const choice = await runtime.choose(slug, 'numbers');
        const settings = (choice?.settings ?? {}) as Record<string, unknown>;
        return {
          ...(choice?.adapterId ? { adapterId: choice.adapterId } : {}),
          ...(typeof settings.e164 === 'string' ? { e164: settings.e164 } : {}),
        };
      } finally {
        await runtime.close();
      }
    },
    async nameLookup(home, e164, on) {
      const line = await byNumber(home, e164);
      if (!line?.target) throw new NumbersError('not_found', 'That number is not here; see cardea numbers list.');
      if (line.channel === 'channel.phone-sip') {
        throw new NumbersError('invalid', NAME_LOOKUP_UNSUPPORTED);
      }
      await withNumbers(home, line.account, async ({ numbers }) => {
        if (numbers.nameLookup === undefined) throw new NumbersError('invalid', NAME_LOOKUP_UNSUPPORTED);
        await numbers.nameLookup(line.provider_id, on);
      });
      await markNameLookup(home, e164, on);
    },
    async fallback(home, e164, url) {
      const line = await byNumber(home, e164);
      if (!line?.target) throw new NumbersError('not_found', 'That number is not here; see cardea numbers list.');
      if (line.channel === 'channel.phone-sip') throw new NumbersError('invalid', FALLBACK_UNSUPPORTED);
      const { address, refusal } = await addressOf(home, line);
      if (refusal !== undefined) throw new NumbersError('invalid', refusal);
      if (address === undefined) {
        throw new NumbersError('invalid', 'Cardea has no public address yet: run cardea start, then try again.');
      }
      // The phone company gets both addresses together; the stored one changes only once it took them.
      await withNumbers(home, line.account, async ({ numbers }) => {
        if (numbers.fallback !== true) throw new NumbersError('invalid', FALLBACK_UNSUPPORTED);
        await numbers.bind(line.provider_id, { voiceUrl: voiceWebhookUrl(address, line.route), fallbackUrl: url });
      });
      await markFallback(home, e164, url);
    },
    async carrierOwns(home, slug, e164) {
      return withNumbers(home, slug, async ({ numbers }) => (await numbers.list()).some((n) => n.e164 === e164));
    },
    async asked(home, slug) {
      const system = await openSystemStore(home);
      const stores = new ReceptionistStores(home, system);
      try {
        return await readPhoneSetup(await stores.get(slug));
      } finally {
        await stores.closeAll();
        await system.close();
      }
    },
    async look(home, slug, query) {
      return withNumbers(home, slug, async ({ numbers }) => {
        const account = await numbers.connect();
        const owned = (await numbers.list()).map((number) => number.e164);
        return {
          account: account.accountLabel,
          trial: account.trial,
          owned,
          ...(query === undefined ? {} : { found: await lookForNumbers(numbers, query, area(home, slug)) }),
          pricesOnRequest: numbers.pricesOnRequest === true,
        };
      });
    },
    async defer(home, slug, intent, reason) {
      const system = await openSystemStore(home);
      const stores = new ReceptionistStores(home, system);
      try {
        await writePhoneSetup(await stores.get(slug), { status: 'pending', intent, reason });
      } finally {
        await stores.closeAll();
        await system.close();
      }
    },
    async finish(home, slug, by, given) {
      const system = await openSystemStore(home);
      const stores = new ReceptionistStores(home, system);
      const runtime = core.open(home);
      try {
        const row = await system.getReceptionist(slug);
        if (row === undefined)
          return { state: 'none', lines: [`no receptionist ${slug}; check cardea receptionist list`] };
        const store = await stores.get(slug);
        const intent = given ?? (await readPhoneSetup(store))?.intent;
        if (intent === undefined) {
          return {
            state: 'none',
            lines: [`${slug} has no phone path to set up; run the setup wizard and answer yes to a phone number.`],
          };
        }
        const refusal = numbersRefusal(await system.installSettings(), row.id);
        if (refusal !== undefined) return { state: 'pending', lines: [], reason: refusal };
        const numbers = await runtime.resolver.get(slug, 'numbers');
        const settings = ((await runtime.choose(slug, 'numbers'))?.settings ?? {}) as Record<string, unknown>;
        let current = typeof settings.e164 === 'string' ? settings.e164 : undefined;
        if (current === undefined && intent.number.choice !== 'skip' && intent.number.e164 !== undefined) {
          const line = await byNumber(home, intent.number.e164);
          if (line?.target && line.target !== slug) {
            const reason = `${line.target} answers that number already. Move it instead.`;
            return { state: 'pending', lines: [], reason };
          }
        }
        let retryIntent = intent;
        const result = await runPhoneEffects(
          {
            ...(numbers.ok ? { numbers: numbers.instance as NumbersAdapter } : {}),
            stored: {
              ...(typeof settings.numberId === 'string' ? { numberId: settings.numberId } : {}),
              ...(typeof settings.e164 === 'string' ? { e164: settings.e164 } : {}),
            },
            receptionistId: row.id,
            bindings: routeOf(home, createRouteBindings(system), () => current),
            install: {
              get: async (key) => (await system.installSettings())[key],
              async set(key, value) {
                await core.setInstall(home, key, value, by);
              },
            },
            async rememberOffer(e164) {
              retryIntent = { ...intent, number: { ...intent.number, e164, buy: 'named' } };
              await writePhoneSetup(store, { status: 'pending', intent: retryIntent });
            },
            async saveNumber(number) {
              await core.patchAdapter(
                home,
                { slug, capability: 'numbers', patch: { numberId: number.numberId, e164: number.e164 } },
                by,
              );
              await core.patchAdapter(home, { slug, capability: 'channel', patch: { numberE164: number.e164 } }, by);
              current = number.e164;
            },
            async addExisting(e164, own) {
              try {
                await addExistingNumber(store, { e164, own });
              } catch (error) {
                if (error instanceof ExistingNumberRefusal) return [`existing number: ${error.message}`];
                throw error;
              }
              return [
                `existing number ${e164}: forward it to ${own} (unconditional forward), then run ${verifyCommand(slug, e164)}`,
              ];
            },
          },
          intent,
        );
        await writePhoneSetup(
          store,
          result.ok ? { status: 'ready', intent } : { status: 'pending', intent: retryIntent, reason: result.reason },
        );
        return result.ok
          ? { state: 'ready', lines: result.lines }
          : { state: 'pending', lines: result.lines, reason: result.reason, ...(result.gone ? { gone: true } : {}) };
      } finally {
        await runtime.close();
        await stores.closeAll();
        await system.close();
      }
    },
  };
}
