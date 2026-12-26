// Finishes a receptionist's phone setup (s1-wizard-e2e): the staged effects of wizard/actions.ts
// over one opened home, with the result kept in the receptionist's own file. Setup calls it right
// after apply; `cardea settings wizard <slug> phone` calls it again, from what was kept, when the
// first run could not finish. Either way a number is bought at most once.
import { type NumberOffer, type NumbersAdapter, NumbersError, type OwnedNumber } from '../contracts/numbers.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import type { ChangeBy } from '../operations/types.js';
import { createRouteBindings } from '../public/binding.js';
import { receptionistSettings } from '../settings/service.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';
import { runPhoneEffects } from '../wizard/actions.js';
import type { PhoneIntent } from '../wizard/steps/phone.js';
import { bindPhoneNumber, voiceWebhookUrl } from './bind.js';
import { addExistingNumber, ExistingNumberRefusal, verifyCommand } from './existing-numbers.js';
import { addLine, importLines, markBound } from './lines.js';
import { type PhoneSetupState, readPhoneSetup, writePhoneSetup } from './setup-state.js';
import { PUBLIC_BASE_URL_KEY } from './stored.js';

export interface PhoneSetupCore {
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
}

export interface PhoneSetup {
  additional?(home: HomePath, slug: Slug, e164: string, offer?: NumberOffer): Promise<boolean>;
  /** Keeps `intent` as pending without touching the carrier, for a run that may not carry it out. */
  defer(home: HomePath, slug: Slug, intent: PhoneIntent, reason: string): Promise<void>;
  /** Runs the effects for `intent`, or for the intent kept from an earlier run when none is given. */
  finish(home: HomePath, slug: Slug, by: ChangeBy, intent?: PhoneIntent): Promise<PhoneSetupOutcome>;
  /** Lists numbers on offer to the receptionist's carrier account. Read-only at the carrier. */
  search(home: HomePath, slug: Slug, query: NumberSearch): Promise<NumberOffer[]>;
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
  /** Whether the receptionist's carrier account owns `e164`. */
  carrierOwns(home: HomePath, slug: Slug, e164: string): Promise<boolean>;
}

export interface NumberSearch {
  country: string;
  areaCode?: string;
  contains?: string;
  limit: number;
}

/** What a person picks a number from (PANT-3453). */
export interface PhoneLook {
  account: string;
  trial: boolean;
  owned: string[];
  offers: NumberOffer[];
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

  return {
    async additional(home, slug, e164, offer) {
      await importLines(home);
      return withNumbers(home, slug, async ({ numbers, system, stored }) => {
        if (!stored) throw new NumbersError('invalid', 'Set up the first number first.');
        const carrier = await receptionistSettings(home, slug);
        if (!carrier.ok) throw new NumbersError('invalid', 'Check phone settings.');
        const { channel, numbers: account } = carrier.settings.document.adapters;
        if (!channel || !account || !channel.id.startsWith('channel.phone-'))
          throw new NumbersError('invalid', 'Check phone settings.');
        const owned = (await numbers.list()).find((n) => n.e164 === e164);
        const chosen = owned ?? (offer?.e164 === e164 ? await numbers.buy(offer.offerId, { e164 }) : undefined);
        if (!chosen) throw new NumbersError('not_found', 'That number is no longer on the account.');
        const line = await addLine(home, slug, account.id, channel.id, chosen.e164, chosen.numberId);
        const url = (await system.installSettings())[PUBLIC_BASE_URL_KEY];
        if (!url || !line) return false;
        try {
          await numbers.bind(line.provider_id, { voiceUrl: voiceWebhookUrl(url, line.route) });
          await markBound(home, line.route, true);
          return true;
        } catch {
          return false;
        }
      });
    },
    async search(home, slug, query) {
      return withNumbers(home, slug, ({ numbers }) => numbers.search(query));
    },
    async buy(home, slug, { e164, country }, by) {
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
        const offers = await numbers.search({ country, contains: e164, limit: 10 });
        const offer = offers.find((candidate) => candidate.e164 === e164);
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
        const bindings = createRouteBindings(system);
        const publicBaseUrl = (await system.installSettings())[PUBLIC_BASE_URL_KEY];
        if (publicBaseUrl === undefined) {
          // The route exists now; the tunnel's address is known, and bound, when the service starts.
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
          offers: query === undefined ? [] : await numbers.search(query),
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
        const numbers = await runtime.resolver.get(slug, 'numbers');
        const settings = ((await runtime.choose(slug, 'numbers'))?.settings ?? {}) as Record<string, unknown>;
        let retryIntent = intent;
        const result = await runPhoneEffects(
          {
            ...(numbers.ok ? { numbers: numbers.instance as NumbersAdapter } : {}),
            stored: {
              ...(typeof settings.numberId === 'string' ? { numberId: settings.numberId } : {}),
              ...(typeof settings.e164 === 'string' ? { e164: settings.e164 } : {}),
            },
            receptionistId: row.id,
            bindings: createRouteBindings(system),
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
          : { state: 'pending', lines: result.lines, reason: result.reason };
      } finally {
        await runtime.close();
        await stores.closeAll();
        await system.close();
      }
    },
  };
}
