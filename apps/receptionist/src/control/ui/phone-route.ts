// A receptionist's phone line, set up by a person in the signed-in browser (PANT-3453, D110): the phone company
// and its keys, then a number the account has or one on offer, then a restart so calls arrive. Trust rules:
// - only a browser session that may write, from a page of this listener, and only for a receptionist it reaches.
//   It is not an operation, so an API token, the operator token, MCP and the setup chat have no form of it;
// - looking costs nothing. Buying is its own request, names the exact number, and is refused unless this same
//   session was shown that number, with its price, in the last ten minutes, and the company still asks that price;
// - a number another receptionist of the install answers is neither shown nor given;
// - a restart waits while a call is live;
// - a receptionist may have several numbers (PANT-3521): one it has, or the account owns, is used and never bought
//   again, and each number is a purchase of its own;
// - the registered-name lookup of a number (PANT-3641) bills each call, so the page says so before it is turned on;
// - a number moves only between receptionists this session reaches, and never while its receptionist is on a call;
// - an inside role answers the team only and gets no phone line (PANT-3339);
// - a key goes to the secret store and is in no answer, log line or audit row.
import { Secret } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LLM_KEY_SECRET } from '../../adapters/llm/descriptor-common.js';
import { CARRIER_PRICES, DEEPGRAM_PRICE, PRICES_AS_OF } from '../../adapters/prices.js';
import { STT_DEEPGRAM_ID } from '../../adapters/stt/deepgram-listener.js';
import { googleStt } from '../../adapters/stt/google.js';
import {
  GOOGLE_SPEECH_MODELS,
  GOOGLE_SPEECH_VOICES,
  GOOGLE_TTS_REUSE_FIELD,
  TTS_GOOGLE_ID,
} from '../../adapters/tts/google.js';
import { roleAudienceOf } from '../../assistants/audience.js';
import { NUMBERS_SEARCH_CAP, type NumberOffer, type NumberPrice, NumbersError } from '../../contracts/numbers.js';
import type { HomePath } from '../../home/resolve.js';
import { runningService } from '../../home/run-file.js';
import { slugField } from '../../operations/ops/fields.js';
import { moreField } from '../../operations/ops/numbers.js';
import { changeNameLookup, changeNumber } from '../../operations/ops/phone-lines.js';
import { OperationError } from '../../operations/registry.js';
import type { ChangeBy, OperationServices, PhoneLineServices } from '../../operations/types.js';
import { byNumber, importLines, LINE_LABEL_MAX, lines } from '../../phone/lines.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { LINK_REMOVED, REMOVED_PROVIDER } from '../../tunnel/port.js';
import { checkFailureLines, checkGuide } from '../../wizard/guide.js';
import { adapterChoiceKey, adapterFieldKey } from '../../wizard/plan.js';
import { type KeyField, keyFieldsOf } from '../../wizard/secret-fields.js';
import { CHANNEL_CAPABILITY, NUMBERS_CAPABILITY, VOICE_RUNTIME_CAPABILITY } from '../../wizard/steps/core.js';
import { NUMBER_CHOICE_FIELD, type PhoneIntent } from '../../wizard/steps/phone.js';
import { PHONE_PATH_ADAPTERS } from '../../wizard/steps/reach.js';
import { apiError } from '../api/errors.js';
import type { OriginPolicy } from '../guards.js';
import { keyValue, type SaveAdapterKeys, signedInPerson } from './person-route.js';

export const PHONE_ROUTE = '/api/v1/ui/phone';

/** How long a number stays buyable after this session was shown it. */
const SHOWN_MS = 10 * 60_000;
/** The most numbers remembered from the looks before. */
const SHOWN_MOST = 1000;
const DEFAULT_COUNTRY = 'US';

/** The model whose key also hears and speaks a Plivo line (PANT-3672), so no other account is needed. */
const GOOGLE_MODEL = 'llm.google';
/** The key of the speech service a Plivo line uses without one, kept by the channel. */
const SPEECH_KEY = 'DEEPGRAM_API_KEY';
const SPEECH_ADAPTER = 'stt.deepgram';

/** The phone companies this page connects from nothing. Any other one is connected under Settings first. */
const COMPANIES = [
  {
    id: 'plivo',
    title: 'Plivo',
    about: 'Lower prices.',
    numbers: 'numbers.plivo',
    channel: 'channel.phone-plivo',
    ownSpeech: false,
  },
  {
    id: 'twilio',
    title: 'Twilio',
    about: 'One account for the number and the speech. It costs more per minute.',
    numbers: 'numbers.twilio',
    channel: 'channel.phone-twilio',
    ownSpeech: true,
  },
] as const;
type Company = (typeof COMPANIES)[number];

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
const country = z.string().regex(/^[A-Za-z]{2}$/);
const body = z.union([
  z.strictObject({ receptionist: slugField }),
  z.strictObject({
    receptionist: slugField,
    company: z.enum(['plivo', 'twilio']),
    keys: z.record(z.string().regex(/^[A-Z0-9_]{1,64}$/), keyValue),
  }),
  z.strictObject({
    receptionist: slugField,
    look: z.strictObject({
      /** Left out together with everything else, the search starts near the company. */
      country: country.optional(),
      area_code: z
        .string()
        .regex(/^\d{2,5}$/)
        .optional(),
      town: z.string().trim().min(1).max(60).optional(),
      region: z.string().trim().min(1).max(40).optional(),
      /** Digits the number should contain, or a word. */
      contains: z
        .string()
        .trim()
        .regex(/^[0-9A-Za-z .()-]{1,24}$/)
        .optional(),
      toll_free: z.boolean().optional(),
      more: moreField.optional(),
    }),
  }),
  z.strictObject({ receptionist: slugField, use: e164 }),
  z.strictObject({ receptionist: slugField, buy: e164 }),
  // Who answers one of its numbers from now on: naming another receptionist moves it there.
  z.strictObject({
    receptionist: slugField,
    number: e164,
    answer: z.strictObject({
      receptionist: slugField,
      assistant: slugField.optional(),
      others: z.array(slugField).max(16).optional(),
      label: z
        .string()
        .trim()
        .max(LINE_LABEL_MAX)
        .regex(/^\P{Cc}*$/u)
        .optional(),
    }),
  }),
  z.strictObject({ receptionist: slugField, number: e164, let_go: z.literal(true) }),
  // Gives the phone company the address for this number again. Buys nothing.
  z.strictObject({ receptionist: slugField, number: e164, connect: z.literal(true) }),
  // The phone company's registered-name lookup for this number, on or off (PANT-3641). It bills each call while on.
  z.strictObject({ receptionist: slugField, number: e164, name_lookup: z.boolean() }),
  z.strictObject({ receptionist: slugField, restart: z.literal(true) }),
]);

export interface PhoneRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  services: OperationServices;
  saveKeys: SaveAdapterKeys;
  /** Asks a provider whether a typed key works; a test stands in for the provider. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

class PhoneRefusal extends Error {}

/** Somebody else took the number in the meantime. Nothing was bought, and the page shows its list again. */
class NumberGone extends PhoneRefusal {
  constructor() {
    super('Somebody else took that number in the meantime. Nothing was bought and nothing is charged.');
  }
}

/** What one session was shown at a receptionist: each number stays buyable for ten minutes. */
interface Shown {
  owned: { at: number; numbers: string[] };
  offers: Map<string, { at: number; country: string; offer: NumberOffer }>;
}

/**
 * What a minute of call typically costs beside each number (PANT-3715, persona finding f14): the phone company's
 * dated list price, and the speech when another company bills it. Null for a company Cardea has no price for.
 */
export interface MinutePrice {
  /** US dollars a minute to the phone company. */
  calls: string;
  company: string;
  /** True when the phone company's price already has the speech in it. */
  speech_included: boolean;
  /** US dollars a minute for the speech, and who bills it, when that is known; null when it is the company's own. */
  speech: { amount: string; by: string } | null;
  as_of: string;
}

/** The typical price a minute for a line on `numbers`, from Cardea's dated list prices. */
export function minutePriceOf(numbers: string | null, stt: string | null): MinutePrice | null {
  const price = numbers === null ? undefined : CARRIER_PRICES[numbers.replace(/^numbers\./, '')];
  if (price === undefined) return null;
  const deepgram = !price.speechIncluded && (stt === null || stt === STT_DEEPGRAM_ID);
  const speechMinute = DEEPGRAM_PRICE.listenMinute + DEEPGRAM_PRICE.speakMinute;
  return {
    calls: String(price.callMinute),
    company: price.name,
    speech_included: price.speechIncluded,
    speech: deepgram ? { amount: speechMinute.toFixed(4), by: DEEPGRAM_PRICE.name } : null,
    as_of: PRICES_AS_OF,
  };
}

/** What the service's own settings say of the phone path, without its keys. */
interface Line {
  numbers: string | null;
  channel: string | null;
  runtime: string | null;
  stt: string | null;
  tts: string | null;
  number: string | undefined;
}

export function registerPhoneRoute(app: FastifyInstance, deps: PhoneRouteDeps): void {
  const { home, services } = deps;
  const now = deps.now ?? Date.now;
  /** What each session was last shown, by session and receptionist. In memory only. */
  const shown = new Map<string, Shown>();
  /** Receptionists whose phone line is being changed now: a second click buys nothing. */
  const busy = new Set<string>();

  async function lineOf(slug: Slug): Promise<Line> {
    const read = await receptionistSettings(home, slug);
    if (!read.ok) throw new PhoneRefusal(read.reason);
    const { adapters } = read.settings.document;
    const stored = adapters[NUMBERS_CAPABILITY]?.settings as { e164?: unknown; numberId?: unknown } | undefined;
    return {
      numbers: adapters[NUMBERS_CAPABILITY]?.id ?? null,
      channel: adapters[CHANNEL_CAPABILITY]?.id ?? null,
      runtime: adapters[VOICE_RUNTIME_CAPABILITY]?.id ?? null,
      stt: adapters.stt?.id ?? null,
      tts: adapters.tts?.id ?? null,
      number: typeof stored?.e164 === 'string' && typeof stored.numberId === 'string' ? stored.e164 : undefined,
    };
  }

  const held = async (slug: Slug, adapterId: string, name: string) =>
    (await services.wizard?.secretPresent(home, { slug, adapterId, name })) === true;

  /** What a line of `company` still needs to hear and speak: nothing, the Google key it has, or a Deepgram key. */
  async function needsSpeech(slug: Slug, line: Line, company: Company): Promise<'google' | 'deepgram' | undefined> {
    if (company.ownSpeech || (line.stt !== null && line.tts !== null)) return undefined;
    if (line.runtime !== null && line.runtime !== PHONE_PATH_ADAPTERS.voice_runtime) return undefined;
    if (await held(slug, company.channel, SPEECH_KEY)) return undefined;
    return (await held(slug, GOOGLE_MODEL, LLM_KEY_SECRET)) ? 'google' : 'deepgram';
  }

  /** True when this company is connected with its keys: they are not asked again. */
  const keysHere = async (slug: Slug, line: Line, company: Company): Promise<boolean> =>
    line.numbers === company.numbers && line.channel === company.channel && !(await keysMissing(slug, line));

  /** True when the company is connected and its keys are here, but nobody would hear or answer a call yet. */
  const isUnfinished = async (slug: Slug, line: Line, company: Company): Promise<boolean> =>
    (await keysHere(slug, line, company)) &&
    (line.runtime === null || (await needsSpeech(slug, line, company)) !== undefined);

  /** What to know before choosing a company: for Plivo also who hears the calls and speaks the answers. */
  async function aboutOf(slug: Slug, line: Line, company: Company): Promise<string> {
    const speech = await needsSpeech(slug, line, company);
    if (speech === undefined) return company.about;
    if (speech === 'deepgram') {
      return `${company.about} It also needs a Deepgram account, which does the listening and speaking.`;
    }
    const does = [line.stt === null ? 'hears the calls' : '', line.tts === null ? 'speaks the answers' : ''];
    return `${company.about} Google ${does.filter(Boolean).join(' and ')}, with the Google key you gave already.`;
  }

  async function keysOf(slug: Slug, line: Line, company: Company): Promise<KeyField[]> {
    const registry = services.wizard?.registry;
    const adapter = registry?.get(company.numbers);
    if (registry === undefined || adapter === undefined) return [];
    const fields = (await keysHere(slug, line, company)) ? [] : keyFieldsOf(adapter);
    if ((await needsSpeech(slug, line, company)) === 'deepgram') {
      const speech = registry.get(SPEECH_ADAPTER);
      const box = speech === undefined ? undefined : keyFieldsOf(speech)[0];
      fields.push({
        ...(box ?? {}),
        name: SPEECH_KEY,
        label: 'Deepgram key',
        required: true,
        about: 'Deepgram turns what callers say into text and speaks the answers.',
      });
    }
    return fields;
  }

  /** True when the chosen phone company still misses one of its own keys. */
  async function keysMissing(slug: Slug, line: Line): Promise<boolean> {
    for (const id of [line.numbers, line.channel]) {
      const adapter = id === null ? undefined : services.wizard?.registry.get(id);
      if (adapter === undefined) return true;
      for (const secret of adapter.secrets) {
        if (secret.required && !(await held(slug, adapter.id, secret.name))) return true;
      }
    }
    return false;
  }

  async function view(phone: PhoneLineServices, slug: Slug) {
    const line = await lineOf(slug);
    const inside = (await roleAudienceOf(home, slug)) === 'inside';
    const registry = services.wizard?.registry;
    const title = line.numbers === null ? undefined : registry?.get(line.numbers)?.title;
    const known = COMPANIES.find((one) => one.numbers === line.numbers);
    const connected =
      line.numbers !== null && line.channel?.startsWith('channel.phone-') === true && !(await keysMissing(slug, line));
    const unfinished = known !== undefined && (await isUnfinished(slug, line, known));
    const asked = await phone.asked(home, slug);
    const running = runningService(home);
    const mine = (await lines(home)).filter((one) => one.target === slug);
    const listed = line.number === undefined ? undefined : await byNumber(home, line.number);
    // The number in its settings may answer for another receptionist by now, or for nobody.
    const number =
      mine.find((one) => one.number === line.number)?.number ??
      mine[0]?.number ??
      (listed === undefined ? line.number : undefined);
    const waiting = mine.some((one) => one.bound === 0 && one.problem === null);
    const restart = number !== undefined && (waiting || running?.publicUrl === undefined);
    const problem = mine.find((one) => one.problem !== null)?.problem ?? asked?.reason ?? null;
    return {
      inside,
      company: known?.title ?? title ?? null,
      connected: connected && !unfinished,
      unfinished,
      number: number ?? null,
      ready: number !== undefined && !unfinished && problem === null && asked?.status !== 'pending' && !restart,
      restart_needed: restart,
      can_restart: restart && (await phone.canRestart()),
      problem: number === undefined ? null : problem,
      companies: await Promise.all(
        COMPANIES.filter((one) => registry?.get(one.numbers) && registry.get(one.channel)).map(async (one) => ({
          id: one.id,
          title: one.title,
          about: await aboutOf(slug, line, one),
          cost: registry?.get(one.numbers)?.guide?.cost ?? null,
          keys: await keysOf(slug, line, one),
        })),
      ),
    };
  }

  /** Checks typed keys with the provider; a refused one stops everything, an unreachable provider does not. */
  async function checkKeys(adapterId: string, values: Readonly<Record<string, string>>): Promise<void> {
    const guide = services.wizard?.registry.get(adapterId)?.guide;
    if (guide === undefined) return;
    const result = await checkGuide(guide, values, deps.fetch);
    if (result?.ok === false && result.redo > 0) throw new PhoneRefusal(checkFailureLines(guide, result).join(' '));
  }

  /** Stores the phone company: its numbers account, its calls, and the voice when none is chosen yet. */
  async function connect(
    phone: PhoneLineServices,
    slug: Slug,
    company: Company,
    keys: Record<string, string>,
    by: ChangeBy,
  ): Promise<void> {
    const line = await lineOf(slug);
    // Connected before, and no key typed again: only what hears and speaks the calls is added.
    const finishing =
      (await isUnfinished(slug, line, company)) && Object.keys(keys).every((name) => name === SPEECH_KEY);
    if (line.number !== undefined && !finishing) {
      throw new PhoneRefusal(`This assistant already has the number ${line.number}.`);
    }
    if (line.channel !== null && !line.channel.startsWith('channel.phone-')) {
      throw new PhoneRefusal('Calls are connected another way for this assistant. Change that under Settings first.');
    }
    if (company.ownSpeech && line.runtime !== null && line.runtime !== PHONE_PATH_ADAPTERS.voice_runtime) {
      throw new PhoneRefusal(`The voice this assistant uses does not work with ${company.title}. Choose Plivo.`);
    }
    const hearing = await needsSpeech(slug, line, company);
    const asked = await keysOf(slug, finishing ? line : { ...line, numbers: null }, company);
    const unknown = Object.keys(keys).find((name) => !asked.some((field) => field.name === name));
    if (unknown !== undefined) throw new PhoneRefusal(`${company.title} takes no key named ${unknown}.`);
    const missing = asked.find((field) => field.required && keys[field.name] === undefined);
    if (missing !== undefined) throw new PhoneRefusal(`Type the ${missing.label} first.`);
    const { [SPEECH_KEY]: speech, ...account } = keys;
    if (!finishing) await checkKeys(company.numbers, account);
    if (speech !== undefined) {
      const listener = services.wizard?.registry.get(SPEECH_ADAPTER);
      const name = listener === undefined ? undefined : keyFieldsOf(listener)[0]?.name;
      if (name !== undefined) await checkKeys(SPEECH_ADAPTER, { [name]: speech });
    }
    // Each step can be repeated: a run that stopped half way is finished by pressing Connect again.
    const apply = async (capability: string, adapter: string, answers: Record<string, string | boolean> = {}) => {
      const secrets =
        capability === NUMBERS_CAPABILITY
          ? new Map(Object.entries(account).map(([k, v]) => [adapterFieldKey(adapter, k), Secret.of(v)] as const))
          : undefined;
      const result = await phone.choose(home, {
        slug,
        capability,
        answers: { [adapterChoiceKey(capability)]: adapter, ...answers },
        ...(secrets === undefined ? {} : { secrets }),
        by,
      });
      if (!result.ok) throw new PhoneRefusal(result.reason);
    };
    if (line.runtime === null) await apply(VOICE_RUNTIME_CAPABILITY, String(PHONE_PATH_ADAPTERS.voice_runtime));
    if (!finishing) {
      await apply(NUMBERS_CAPABILITY, company.numbers, {
        [adapterFieldKey(company.numbers, NUMBER_CHOICE_FIELD)]: 'skip',
      });
      await apply(CHANNEL_CAPABILITY, company.channel, {
        [adapterFieldKey(company.channel, 'same_account_as_number')]: true,
      });
    }
    if (hearing === 'google') {
      if (line.stt === null) {
        await apply('stt', googleStt.id, { [adapterFieldKey(googleStt.id, GOOGLE_TTS_REUSE_FIELD)]: true });
      }
      if (line.tts === null) {
        await apply('tts', TTS_GOOGLE_ID, {
          [adapterFieldKey(TTS_GOOGLE_ID, 'model')]: GOOGLE_SPEECH_MODELS[0],
          [adapterFieldKey(TTS_GOOGLE_ID, 'voice')]: GOOGLE_SPEECH_VOICES[0],
          [adapterFieldKey(TTS_GOOGLE_ID, GOOGLE_TTS_REUSE_FIELD)]: true,
        });
      }
    }
    if (speech !== undefined) await deps.saveKeys(home, slug, company.channel, new Map([[SPEECH_KEY, speech]]));
  }

  /** The numbers the install's other receptionists answer: one number never rings two of them. */
  async function takenByOthers(slug: Slug): Promise<Set<string>> {
    const others = (await services.listReceptionists(home)).filter((row) => row.slug !== slug);
    const lines = await Promise.all(others.map((row) => lineOf(row.slug as Slug).catch(() => undefined)));
    return new Set(lines.flatMap((line) => (line?.number === undefined ? [] : [line.number])));
  }

  async function callIsLive(): Promise<boolean> {
    if (services.liveCalls === undefined) return false;
    for (const { slug } of await services.listReceptionists(home)) {
      if ((await services.liveCalls(home, slug as Slug)).list().length > 0) return true;
    }
    return false;
  }

  /** Asks the company once more just before a purchase: it goes ahead only at the price this session was shown. */
  async function samePriceNow(phone: PhoneLineServices, slug: Slug, was: NumberOffer, where: string): Promise<void> {
    const is = await phone.offer(home, slug, where, was.e164);
    if (is === undefined) throw new NumberGone();
    const same = (a: NumberPrice | undefined, b: NumberPrice | undefined) =>
      a?.amount === b?.amount && a?.currency === b?.currency;
    if (!same(was.monthlyPrice, is.monthlyPrice) || !same(was.oneOffPrice, is.oneOffPrice)) {
      throw new PhoneRefusal('The price of that number changed. Look for numbers again. Nothing was bought.');
    }
  }

  /** The number this session was shown and may now have, or a refusal in plain words. */
  function chosen(seen: Shown | undefined, number: string, buying: boolean) {
    const offered = buying ? seen?.offers.get(number) : undefined;
    const at = buying ? offered?.at : seen?.owned.at;
    if (seen === undefined || (at !== undefined && now() - at > SHOWN_MS)) {
      throw new PhoneRefusal('The list of numbers is out of date. Look for numbers again. Nothing was bought.');
    }
    if (buying ? offered === undefined : !seen.owned.numbers.includes(number)) {
      throw new PhoneRefusal('That number is not in the list. Look for numbers again. Nothing was bought.');
    }
    return offered;
  }

  async function finish(
    phone: PhoneLineServices,
    slug: Slug,
    number: string,
    choice: 'use_existing' | 'search_and_buy',
    where: string,
    by: ChangeBy,
  ): Promise<void> {
    const line = await lineOf(slug);
    if (line.number !== undefined && line.number !== number) {
      throw new PhoneRefusal(`This assistant already has the number ${line.number}. Nothing was bought.`);
    }
    const before = (await phone.asked(home, slug))?.intent;
    const tunnel = await services.tunnelStatus?.(home);
    // An install still set to the changing link of versions before 0.1.3 has no address a number could be
    // connected to (D264). It is said here, before anything is bought, and no choice is made for the operator.
    if (tunnel?.provider === REMOVED_PROVIDER) throw new PhoneRefusal(LINK_REMOVED);
    // What such a version stored for this assistant is not carried on; the install's present choice is.
    const kept = (before?.publicAddress.provider as string | undefined) === REMOVED_PROVIDER ? undefined : before;
    const publicAddress: PhoneIntent['publicAddress'] =
      kept?.publicAddress ??
      (tunnel?.provider === 'own_url' && tunnel.publicBaseUrl !== undefined
        ? { provider: 'own_url', url: tunnel.publicBaseUrl }
        : { provider: 'tailscale' });
    const outcome = await phone.finish(home, slug, by, {
      number: { choice, e164: number, buy: 'named', country: where },
      publicAddress,
      ...(before?.existing === undefined ? {} : { existing: before.existing }),
    });
    // Written down even when it could not be connected yet: it is this receptionist's, and is not bought again.
    await importLines(home);
    if (outcome.gone) throw new NumberGone();
    if (outcome.state !== 'ready') throw new PhoneRefusal(outcome.reason ?? 'The number was not set up. Try again.');
    await phone.point(home, number);
  }

  app.post(PHONE_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, deps.policy);
    if (caller === undefined) return reply;
    const phone = services.phoneLine;
    if (phone === undefined || services.wizard === undefined) return apiError(reply, 'unsupported_surface');
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input', 'That does not look right. Check it and try again.');
    const ask = parsed.data;
    const slug = ask.receptionist as Slug;
    if (!caller.receptionists.includes(slug)) return apiError(reply, 'forbidden');
    const looking = Object.keys(ask).length === 1;
    if (!looking && busy.has(slug)) return apiError(reply, 'invalid_input', 'This is being done now. Wait a moment.');
    if (!looking) busy.add(slug);
    try {
      if (looking) return await view(phone, slug);
      if ('restart' in ask) {
        // The whole install goes down for a moment: only for somebody who reaches all of it.
        const all = (await services.listReceptionists(home)).map((row) => row.slug);
        if (!all.every((one) => caller.receptionists.includes(one))) return apiError(reply, 'forbidden');
        if (await callIsLive()) {
          throw new PhoneRefusal('A call is going on. Restart when it has ended, so nobody is cut off.');
        }
        return { restarting: await phone.restart() };
      }
      if ('number' in ask) {
        const reaches = (one: string) => caller.receptionists.includes(one);
        if ('connect' in ask) {
          const line = await byNumber(home, ask.number);
          if (!line?.target || !reaches(line.target) || !reaches(line.account)) return apiError(reply, 'forbidden');
          return { number: ask.number, connected: await phone.point(home, ask.number) };
        }
        if ('name_lookup' in ask) {
          await changeNameLookup({ home, services }, ask.number, reaches, ask.name_lookup);
          return { number: ask.number, name_lookup: ask.name_lookup };
        }
        const next = 'answer' in ask ? ask.answer : undefined;
        await changeNumber(
          { home, services },
          ask.number,
          reaches,
          next && {
            target: next.receptionist,
            ...(next.assistant === undefined ? {} : { assistant: next.assistant }),
            ...(next.others === undefined ? {} : { allowed: next.others }),
            ...(next.label === undefined ? {} : { label: next.label }),
          },
        );
        return { number: ask.number, receptionist: next?.receptionist ?? null };
      }
      if ((await roleAudienceOf(home, slug)) === 'inside') {
        throw new PhoneRefusal('This assistant works for your team only, so it gets no phone number.');
      }
      // The person at the signed-in browser confirms this, as an approval there does (D110).
      const by: ChangeBy = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' };
      const key = `${caller.id} ${slug}`;
      if ('company' in ask) {
        const company = COMPANIES.find((one) => one.id === ask.company);
        if (company === undefined) return apiError(reply, 'invalid_input');
        await connect(phone, slug, company, ask.keys, by);
        return await view(phone, slug);
      }
      if ('look' in ask) {
        const { area_code, more, toll_free, ...asked } = ask.look;
        const minute = await lineOf(slug).then((line) => minutePriceOf(line.numbers, line.stt));
        const look = await phone.look(home, slug, {
          ...asked,
          areaCode: area_code,
          tollFree: toll_free,
          from: more,
          limit: NUMBERS_SEARCH_CAP,
        });
        const { found } = look;
        if (found === undefined) return apiError(reply, 'invalid_input');
        const taken = await takenByOthers(slug);
        for (const line of await lines(home)) taken.add(line.number);
        const owned = look.owned.filter((one) => !taken.has(one));
        const offers = found.offers.filter((one) => !taken.has(one.e164) && !look.owned.includes(one.e164));
        const at = now();
        // What earlier looks showed stays: somebody picks one number here and another in the next town.
        const kept = [...(shown.get(key)?.offers ?? [])]
          .filter(([, one]) => at - one.at <= SHOWN_MS)
          .slice(-SHOWN_MOST);
        const { country: where } = found.asked;
        shown.set(key, {
          owned: { at, numbers: owned },
          offers: new Map([...kept, ...offers.map((offer) => [offer.e164, { at, country: where, offer }] as const)]),
        });
        const { near, filters } = found;
        return {
          account: look.account,
          trial: look.trial,
          owned,
          offers: offers.map((offer) => ({
            number: offer.e164,
            written: offer.written,
            place: [offer.locality, offer.region].filter(Boolean).join(', ') || null,
            price: offer.monthlyPrice ?? null,
            one_off: offer.oneOffPrice ?? null,
            calls: offer.capabilities.voice,
            texts: offer.capabilities.sms ?? null,
            needs: offer.needs ?? null,
          })),
          prices_on_request: look.pricesOnRequest,
          minute,
          more: found.more ?? null,
          asked: {
            country: where,
            area_code: found.asked.areaCode ?? null,
            town: found.asked.town ?? null,
            region: found.asked.region ?? null,
            contains: found.asked.contains ?? null,
            toll_free: found.asked.tollFree === true,
          },
          near: near === undefined ? null : { from: near.from, town: near.town ?? null },
          filters: {
            area_code: filters.areaCode,
            town: filters.town,
            region: filters.region,
            town_needs_region: filters.townNeedsRegion,
            contains: filters.digits,
            toll_free: filters.tollFree,
          },
          nearby: found.nearby.map((place) => ({
            area_code: place.areaCode ?? null,
            town: place.town ?? null,
            region: place.region ?? null,
          })),
        };
      }
      if (!('buy' in ask || 'use' in ask)) return apiError(reply, 'invalid_input');
      const buying = 'buy' in ask;
      const number = buying ? ask.buy : ask.use;
      await importLines(home);
      const known = await byNumber(home, number);
      if (!buying && known?.target === slug) {
        // Its own number again: only what was left undone is finished.
        const unfinished = (await phone.asked(home, slug))?.status === 'pending';
        if (unfinished && (await lineOf(slug)).number === number) {
          await finish(phone, slug, number, 'use_existing', DEFAULT_COUNTRY, by);
        } else await phone.point(home, number);
        return { ...(await view(phone, slug)), number };
      }
      const seen = shown.get(key);
      const offered = chosen(seen, number, buying);
      // Shown once, bought or refused once: a second press needs a new look.
      const settled = () => (buying ? seen?.offers.delete(number) : shown.delete(key));
      if ((await takenByOthers(slug)).has(number)) {
        throw new PhoneRefusal('Another assistant answers that number. Nothing was bought.');
      }
      // Not its first number, or one that was let go before: written beside the first.
      if (known !== undefined || (await lineOf(slug)).number !== undefined) {
        if (offered !== undefined) await samePriceNow(phone, slug, offered.offer, offered.country);
        settled();
        await phone.additional(home, slug, number, offered?.offer);
        return { ...(await view(phone, slug)), number };
      }
      if (offered !== undefined) await samePriceNow(phone, slug, offered.offer, offered.country);
      const where = offered?.country ?? DEFAULT_COUNTRY;
      await finish(phone, slug, number, buying ? 'search_and_buy' : 'use_existing', where, by);
      settled();
      return await view(phone, slug);
    } catch (error) {
      const gone = error instanceof NumberGone || (error instanceof NumbersError && error.kind === 'not_found');
      if (gone && 'buy' in ask) return apiError(reply, 'gone', error.message);
      // Only words Cardea wrote: a carrier's own text never gets here (contracts/numbers.ts).
      if (error instanceof OperationError || error instanceof PhoneRefusal || error instanceof NumbersError) {
        return apiError(reply, 'invalid_input', error.message);
      }
      throw error;
    } finally {
      if (!looking) busy.delete(slug);
    }
  });
}
