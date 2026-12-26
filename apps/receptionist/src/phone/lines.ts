// Every phone number of the install and what a person does with one (PANT-3521): give a receptionist another
// number, say who answers it, move it to another receptionist, let it go. The number book (number-book.ts) says
// whom a number reaches; the receptionist's own settings keep one of its numbers as its main one, for the calls it
// makes itself. Rules held here, whoever asks:
// - a number reaches one receptionist, and a receptionist for the team only gets none (PANT-3339);
// - a number is bought at most once: one the install has, or the account owns, is used and never bought again;
// - keys of a phone company are copied from one receptionist to another inside this install only, never shown;
// - letting a number go changes nothing at the phone company, which keeps charging until it is cancelled there.
import type { AdapterDescriptor, Registry } from '@cardea/conversation';
import { PHONE_SIP_ID } from '../adapters/channel/phone-sip/descriptor.js';
import { roleAudienceOf } from '../assistants/audience.js';
import { NumbersError, type OwnedNumber } from '../contracts/numbers.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import type { ChangeBy } from '../operations/types.js';
import { createRouteBindings } from '../public/binding.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { PHONE_PATH_ADAPTERS } from '../wizard/steps/reach.js';
import { bindPhoneNumber } from './bind.js';
import {
  type BookedNumber,
  bookNumber,
  labelNumber,
  letNumberGo,
  markNumber,
  readBook,
  setNumberAssistants,
} from './number-book.js';
import { numbersOver, type PhoneSetupCore } from './setup.js';
import { readPhoneSetup, writePhoneSetup } from './setup-state.js';
import { TUNNEL_PROVIDER_KEY, tunnelAddress } from './start-hook.js';
import { PUBLIC_BASE_URL_KEY } from './stored.js';

const NUMBERS = 'numbers';
const CHANNEL = 'channel';
const VOICE = 'voice_runtime';

export interface PhoneLinesCore extends Pick<PhoneSetupCore, 'open' | 'patchAdapter'> {
  registry: Registry;
  setAdapter(
    home: HomePath,
    input: { slug: Slug; capability: string; adapter: string; settings: Record<string, unknown> },
    by: ChangeBy,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  saveKeys(home: HomePath, slug: string, adapterId: string, keys: ReadonlyMap<string, string>): Promise<void>;
}

export interface PhoneNumberLine {
  e164: string;
  receptionist: Slug;
  /** The numbers adapter it was got with; the channel's own id for a number typed into a SIP trunk. */
  adapterId: string;
  label: string | null;
  /** Who answers it by default, when that was chosen for this number. */
  assistant: string | null;
  others: string[];
  /** The one the receptionist makes its own calls from. */
  main: boolean;
  /** False for a number that is changed at the phone company and in the channel's settings only (a SIP trunk). */
  managed: boolean;
  /** `live`: calls arrive now. `needs_start`: once Cardea was started (again). `problem`: not yet, with why. */
  state: 'live' | 'needs_start' | 'problem';
  problem: string | null;
}

export interface PhoneLines {
  list(home: HomePath): Promise<PhoneNumberLine[]>;
  /** Another number for a receptionist whose phone company is connected: one the account owns, or a purchase. */
  add(
    home: HomePath,
    slug: Slug,
    wanted: { e164: string; country: string; buy: boolean },
    by: ChangeBy,
  ): Promise<{ how: 'kept' | 'owned' | 'bought' }>;
  /** Points a number here at the phone company, now or at the next start. Buys nothing. */
  point(home: HomePath, e164: string): Promise<PhoneNumberLine>;
  move(home: HomePath, input: { e164: string; from: Slug; to: Slug }, by: ChangeBy): Promise<PhoneNumberLine>;
  letGo(home: HomePath, slug: Slug, e164: string, by: ChangeBy): Promise<void>;
  label(home: HomePath, slug: Slug, e164: string, label: string | null): Promise<void>;
  answer(
    home: HomePath,
    slug: Slug,
    e164: string,
    who: { assistant: string; others: readonly string[] } | null,
  ): Promise<void>;
  /** Connects `to` to the phone company `from` uses, with the same keys. They stay inside this install. */
  shareCompany(home: HomePath, from: Slug, to: Slug, by: ChangeBy): Promise<void>;
}

const refuse = (message: string): never => {
  throw new NumbersError('invalid', message);
};

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const without = (settings: unknown, names: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries((settings ?? {}) as object).filter(([name]) => !names.includes(name)));

/** One receptionist's phone path as its settings hold it. */
async function pathOf(runtime: HomeRuntime, slug: Slug) {
  const [numbers, channel, voice] = await Promise.all(
    [NUMBERS, CHANNEL, VOICE].map((capability) => runtime.choose(slug, capability)),
  );
  const own = (numbers?.settings ?? {}) as Record<string, unknown>;
  const e164 = textOf(own.e164);
  const numberId = textOf(own.numberId);
  return { numbers, channel, voice, main: e164 && numberId ? { e164, numberId } : undefined };
}

export function createPhoneLines(core: PhoneLinesCore): PhoneLines {
  const withNumbers = numbersOver(core);

  async function overHome<T>(home: HomePath, run: (runtime: HomeRuntime) => Promise<T>): Promise<T> {
    const runtime = core.open(home);
    try {
      return await run(runtime);
    } finally {
      await runtime.close();
    }
  }

  /** What an older setup run left unfinished about this number, in Cardea's own words. */
  async function setupProblem(home: HomePath, slug: Slug, e164: string): Promise<string | undefined> {
    const file = await openReceptionistFile(home, slug);
    try {
      const asked = await readPhoneSetup(file.store);
      if (asked?.status !== 'pending') return undefined;
      const about = asked.intent.number.e164;
      return about === undefined || about === e164 ? asked.reason : undefined;
    } finally {
      await file.close();
    }
  }

  const list: PhoneLines['list'] = async (home) => {
    const book = await readBook(home);
    const up = runningService(home)?.publicUrl !== undefined;
    return overHome(home, async (runtime) => {
      const lines: PhoneNumberLine[] = [];
      for (const { slug } of await runtime.access.receptionists()) {
        const path = await pathOf(runtime, slug);
        const add = async (e164: string, adapterId: string, main: boolean, managed: boolean, row?: BookedNumber) => {
          const problem = row?.problem ?? (main ? await setupProblem(home, slug, e164) : undefined);
          lines.push({
            e164,
            receptionist: slug,
            adapterId,
            label: row?.label ?? null,
            assistant: row?.assistant ?? null,
            others: row?.others ?? [],
            main,
            managed,
            state: problem !== undefined ? 'problem' : up && row?.waitingStart !== true ? 'live' : 'needs_start',
            problem: problem ?? null,
          });
        };
        const { main, numbers, channel } = path;
        const row = book.find((one) => one.e164 === main?.e164);
        const elsewhere = row?.state === 'in_use' && row.role !== slug;
        if (main !== undefined && numbers !== null && numbers !== undefined && !elsewhere) {
          await add(main.e164, numbers.adapterId, true, true, row?.role === slug ? row : undefined);
        }
        for (const one of book) {
          if (one.role !== slug || one.state !== 'in_use' || one.e164 === main?.e164) continue;
          await add(one.e164, one.adapterId, false, true, one);
        }
        if (channel?.adapterId === PHONE_SIP_ID) {
          const typed = (channel.settings as { numbers?: unknown } | undefined)?.numbers;
          for (const e164 of Array.isArray(typed) ? typed : []) await add(String(e164), PHONE_SIP_ID, false, false);
        }
      }
      return lines;
    });
  };

  /** The line of one number, when `slug` answers it. A number only in its settings is written in the book first. */
  async function ownLine(home: HomePath, slug: Slug, e164: string): Promise<PhoneNumberLine> {
    const line = (await list(home)).find((one) => one.e164 === e164);
    if (line === undefined || line.receptionist !== slug) {
      return refuse(`${slug} does not answer ${e164}; cardea numbers list shows every number.`);
    }
    if (!line.managed) refuse(`${e164} is on a SIP trunk: change it at the phone company and in the calls settings.`);
    await adoptOne(home, slug);
    return line;
  }

  async function adoptOne(home: HomePath, slug: Slug): Promise<void> {
    const path = await overHome(home, (runtime) => pathOf(runtime, slug));
    if (path.main === undefined || path.numbers === null || path.numbers === undefined) return;
    await bookNumber(home, { ...path.main, role: slug, adapterId: path.numbers.adapterId }, { keep: true });
  }

  async function setMain(home: HomePath, slug: Slug, number: OwnedNumber | undefined, by: ChangeBy): Promise<void> {
    const patch = { numberId: number?.numberId, e164: number?.e164 };
    await core.patchAdapter(home, { slug, capability: NUMBERS, patch }, by);
    await core.patchAdapter(home, { slug, capability: CHANNEL, patch: { numberE164: number?.e164 } }, by);
  }

  /** `e164` is no longer this receptionist's: another of its numbers becomes the main one, or none is. */
  async function dropMain(home: HomePath, slug: Slug, e164: string, by: ChangeBy): Promise<void> {
    const path = await overHome(home, (runtime) => pathOf(runtime, slug));
    if (path.main?.e164 !== e164) return;
    const next = (await readBook(home)).find((one) => one.role === slug && one.state === 'in_use' && one.e164 !== e164);
    await setMain(home, slug, next, by);
    // Finishing an old setup again must not look for, or buy, a number that is gone.
    const file = await openReceptionistFile(home, slug);
    try {
      const asked = await readPhoneSetup(file.store);
      if (asked?.intent.number.e164 === e164) {
        await writePhoneSetup(file.store, {
          status: 'ready',
          intent: { ...asked.intent, number: { choice: 'skip', buy: asked.intent.number.buy } },
        });
      }
    } finally {
      await file.close();
    }
  }

  async function notInside(home: HomePath, slug: Slug): Promise<void> {
    if ((await roleAudienceOf(home, slug)) === 'inside') {
      refuse(`${slug} works for your team only, so it gets no phone number. Choose a receptionist for people outside.`);
    }
  }

  const point: PhoneLines['point'] = async (home, e164) => {
    const row = (await readBook(home)).find((one) => one.e164 === e164 && one.state === 'in_use');
    if (row === undefined) return refuse(`${e164} is not a number of this install.`);
    const slug = row.role as Slug;
    try {
      const now = await withNumbers(home, slug, async ({ numbers, system, receptionistId }) => {
        const bindings = createRouteBindings(system);
        const install = await system.installSettings();
        // A quick tunnel's address is only good while this service holds the tunnel open.
        const address =
          install[TUNNEL_PROVIDER_KEY] === 'cloudflared' ? tunnelAddress(home) : install[PUBLIC_BASE_URL_KEY];
        if (address === undefined) {
          await bindings.bindRoute({ receptionistId }, numbers.channelId ?? 'channel.phone-twilio');
          return false;
        }
        await bindPhoneNumber(
          { bindings, numbers },
          { receptionistId, numberId: row.numberId, publicBaseUrl: address },
        );
        return true;
      });
      await markNumber(home, e164, { waitingStart: !now });
    } catch (error) {
      if (!(error instanceof NumbersError)) throw error;
      await markNumber(home, e164, { waitingStart: false, problem: error.message });
    }
    return ownLine(home, slug, e164);
  };

  const shareCompany: PhoneLines['shareCompany'] = async (home, from, to, by) => {
    await notInside(home, to);
    const copied = await overHome(home, async (runtime) => {
      const [source, target] = await Promise.all([pathOf(runtime, from), pathOf(runtime, to)]);
      const { numbers, channel } = source;
      if (!numbers || !channel) return refuse(`${from} has no phone company connected.`);
      if (target.main !== undefined && target.numbers?.adapterId !== numbers.adapterId) {
        refuse(`${to} already has a number from another phone company. One receptionist uses one phone company.`);
      }
      if (target.channel && !target.channel.adapterId.startsWith('channel.phone-')) {
        refuse(`Calls are connected another way for ${to}. Change that under Settings first.`);
      }
      const plivo = channel.adapterId === 'channel.phone-plivo';
      const voice = target.voice?.adapterId;
      if (!plivo && voice !== undefined && voice !== PHONE_PATH_ADAPTERS.voice_runtime) {
        refuse(`The voice ${to} uses does not work with this phone company.`);
      }
      const keysOf = async (adapterId: string) => {
        const adapter = core.registry.get(adapterId) as AdapterDescriptor<string>;
        const held = runtime.access.secretsFor(from, adapter);
        const keys = new Map<string, string>();
        for (const { name, required } of adapter.secrets) {
          const value = (await held.get(name))?.reveal();
          if (value !== undefined) keys.set(name, value);
          else if (required) refuse(`A key of the phone company is missing on ${from}. Connect it there first.`);
        }
        return keys;
      };
      return {
        numbers: {
          adapter: numbers.adapterId,
          keys: await keysOf(numbers.adapterId),
          settings: without(numbers.settings, ['numberId', 'e164']),
        },
        channel: {
          adapter: channel.adapterId,
          keys: await keysOf(channel.adapterId),
          settings: without(channel.settings, ['numberE164', 'callers', 'menu', 'acceptFrom']),
        },
        voice: voice === undefined,
      };
    });
    const choose = async (capability: string, adapter: string, settings: Record<string, unknown>) => {
      const result = await core.setAdapter(home, { slug: to, capability, adapter, settings }, by);
      if (!result.ok) refuse(result.reason);
    };
    for (const part of [copied.numbers, copied.channel]) await core.saveKeys(home, to, part.adapter, part.keys);
    if (copied.voice) await choose(VOICE, String(PHONE_PATH_ADAPTERS.voice_runtime), {});
    await choose(NUMBERS, copied.numbers.adapter, copied.numbers.settings);
    await choose(CHANNEL, copied.channel.adapter, copied.channel.settings);
  };

  return {
    list,
    point,
    shareCompany,

    async add(home, slug, { e164, country, buy }, by) {
      await notInside(home, slug);
      const taken = (await list(home)).find((one) => one.e164 === e164);
      if (taken !== undefined && taken.receptionist !== slug) {
        refuse(`${taken.receptionist} answers that number already. Move it instead. Nothing was bought.`);
      }
      if (taken !== undefined) {
        await adoptOne(home, slug);
        await point(home, e164);
        return { how: 'kept' };
      }
      await adoptOne(home, slug);
      const path = await overHome(home, (runtime) => pathOf(runtime, slug));
      const adapterId = path.numbers?.adapterId ?? '';
      const got = await withNumbers(home, slug, async ({ numbers }) => {
        const owned = (await numbers.list()).find((one) => one.e164 === e164);
        let result: { number: OwnedNumber; how: 'owned' | 'bought' } | undefined;
        if (owned !== undefined) result = { number: owned, how: 'owned' };
        else if (buy) {
          const offers = await numbers.search({ country, contains: e164, limit: 10 });
          const offer = offers.find((one) => one.e164 === e164);
          if (offer !== undefined) result = { number: await numbers.buy(offer.offerId, { e164 }), how: 'bought' };
        }
        if (result === undefined) {
          throw new NumbersError('not_found', 'That number is not there any more. Look again and choose another.');
        }
        return result;
      });
      // Written at once, before anything else can fail, so a repeat finds it and buys nothing.
      await bookNumber(home, { ...got.number, role: slug, adapterId });
      if (path.main === undefined) await setMain(home, slug, got.number, by);
      await point(home, e164);
      return { how: got.how };
    },

    async move(home, { e164, from, to }, by) {
      await ownLine(home, from, e164);
      if (from === to) refuse(`${to} answers that number already.`);
      await notInside(home, to);
      const { source, target } = await overHome(home, async (runtime) => ({
        source: await pathOf(runtime, from),
        target: await pathOf(runtime, to),
      }));
      const adapterId = source.numbers?.adapterId ?? '';
      const connected = await overHome(home, async (runtime) =>
        target.numbers?.adapterId !== adapterId || target.channel?.adapterId !== source.channel?.adapterId
          ? false
          : (await runtime.resolver.get(to, NUMBERS)).ok,
      );
      if (!connected) await shareCompany(home, from, to, by);
      const owned = await withNumbers(home, to, async ({ numbers }) =>
        (await numbers.list()).find((one) => one.e164 === e164),
      );
      if (owned === undefined) {
        return refuse(`${to} uses another account at the phone company, and ${e164} is not in it. Nothing was moved.`);
      }
      // From here on a call to the number is the new receptionist's, also one that still arrives at the old address.
      await bookNumber(home, { e164, numberId: owned.numberId, role: to, adapterId });
      if (target.main === undefined || !connected) await setMain(home, to, owned, by);
      await dropMain(home, from, e164, by);
      return point(home, e164);
    },

    async letGo(home, slug, e164, by) {
      await ownLine(home, slug, e164);
      await letNumberGo(home, e164);
      await dropMain(home, slug, e164, by);
    },

    async label(home, slug, e164, label) {
      await ownLine(home, slug, e164);
      await labelNumber(home, e164, label);
    },

    async answer(home, slug, e164, who) {
      await ownLine(home, slug, e164);
      await setNumberAssistants(home, { e164, role: slug }, who);
    },
  };
}
