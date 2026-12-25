// Settings > Phone line (PANT-3453, D110): a signed-in person gives one receptionist a phone line without a
// terminal. They pick the phone company and paste its keys, pick a number the account has or one on offer with
// its monthly price, confirm the purchase in its own step, and restart Cardea so calls arrive. Like the other
// person routes this is not an operation: the operator token, API tokens, MCP and the setup chat have no form of
// it, and `numbers.buy` / `numbers.bind` stay terminal-only for them. Trust rules:
// - the session must reach the receptionist; restarting the service, which every receptionist shares, needs a
//   session that reaches all of them;
// - nothing is bought without the `buy` step, which names the number and the price the page showed: the
//   purchase goes ahead only while the carrier still offers that number at exactly that price, and a number the
//   person picked as owned is never bought. A receptionist has at most one number (the phone setup keeps it);
// - an inside role is never given a line (PANT-3339);
// - a key goes from the request body to the secret store and is in no answer, log line or audit row;
// - a restart waits while a call is live.
import type { AdapterDescriptor, Registry } from '@cardea/conversation';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { insideRoleRefusal, roleAudienceOf } from '../../assistants/audience.js';
import type { HomePath } from '../../home/resolve.js';
import type { BearerCaller } from '../../http/auth.js';
import { slugField } from '../../operations/ops/fields.js';
import type { ChangeBy, OperationServices } from '../../operations/types.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { checkFailureLines, checkGuide } from '../../wizard/guide.js';
import { type KeyField, keyFieldsOf } from '../../wizard/secret-fields.js';
import { normalisedNumber } from '../../wizard/steps/phone.js';
import { PHONE_PATH_ADAPTERS } from '../../wizard/steps/reach.js';
import { apiError } from '../api/errors.js';
import type { SaveAdapterKeys } from './person-route.js';

export const PHONE_ROUTE = '/api/v1/ui/phone';

const RESTART_WHILE_LIVE = 'A call is live. Restart when it has ended, so nobody is cut off.';

/** One line of printable characters: nothing that could start another line of the secret file. */
const keyValue = z.string().regex(/^[\x21-\x7e]{1,4096}$/);
const country = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/)
  .transform((value) => value.toUpperCase());
const price = z.strictObject({ amount: z.string().max(32), currency: z.string().max(8) });

const phoneBody = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('look'), receptionist: slugField }),
  z.strictObject({
    step: z.literal('carrier'),
    receptionist: slugField,
    carrier: z.string().regex(/^[a-z0-9-]{1,32}$/),
    keys: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), keyValue),
  }),
  z.strictObject({
    step: z.literal('numbers'),
    receptionist: slugField,
    country,
    area_code: z
      .string()
      .trim()
      .regex(/^[0-9]{2,5}$/)
      .optional(),
  }),
  z.strictObject({
    step: z.literal('buy'),
    receptionist: slugField,
    number: z.string().max(32),
    country,
    /** The price the page showed for this number; `null` when it showed none. */
    price: price.nullable(),
    /** The person picked it from the numbers the account owns: it is never bought. */
    owned: z.boolean(),
  }),
  z.strictObject({ step: z.literal('restart') }),
]);

export interface PhoneRouteDeps {
  home: HomePath;
  services: OperationServices;
  saveKeys: SaveAdapterKeys;
  fetch?: typeof globalThis.fetch;
  /** The person-route door: the signed-in browser session that may change things, or `undefined` once refused. */
  person(request: FastifyRequest, reply: FastifyReply): Extract<BearerCaller, { kind: 'ui' }> | undefined;
}

/** A phone company Cardea can buy numbers from and answer calls on: a numbers adapter with its phone channel. */
interface Carrier {
  id: string;
  name: string;
  numbers: AdapterDescriptor<string>;
  channel: AdapterDescriptor<string>;
}

function carriersOf(registry: Registry): Carrier[] {
  const carriers: Carrier[] = [];
  for (const numbers of registry.byCapability('numbers')) {
    const id = numbers.id.slice('numbers.'.length);
    const channel = registry.get(`channel.phone-${id}`);
    if (channel === undefined || channel.capability !== 'channel') continue;
    carriers.push({ id, name: numbers.title.replace(/ numbers$/, ''), numbers, channel });
  }
  return carriers;
}

/** The person in the browser, as the settings service records them: a person who confirmed it (D110). */
const changedBy = (caller: { id: string }): ChangeBy => ({
  actor: 'operator',
  via: 'cli',
  confirmedVia: 'prompt',
  client: 'browser',
  tokenId: caller.id,
});

/** The carrier's failure in plain words; anything unexpected names no carrier detail. */
function carrierMessage(error: unknown): string {
  if (error instanceof Error && error.name === 'NumbersError') return error.message;
  return 'The phone company could not be asked just now. Try again in a minute.';
}

export function registerPhoneRoute(app: FastifyInstance, deps: PhoneRouteDeps): void {
  const { home, services } = deps;

  async function liveCalls(): Promise<number> {
    if (services.liveCalls === undefined) return 0;
    let live = 0;
    for (const { slug } of await services.listReceptionists(home)) {
      live += (await services.liveCalls(home, slug as Slug)).list().length;
    }
    return live;
  }

  /** The numbers the install's other receptionists answer: one number never rings two receptionists. */
  async function takenByOthers(slug: Slug): Promise<Map<string, string>> {
    const taken = new Map<string, string>();
    for (const row of await services.listReceptionists(home)) {
      if (row.slug === slug) continue;
      const read = await receptionistSettings(home, row.slug as Slug);
      const e164 = read.ok
        ? (read.settings.document.adapters.numbers?.settings as Record<string, unknown> | undefined)?.e164
        : undefined;
      if (typeof e164 === 'string') taken.set(e164, row.slug);
    }
    return taken;
  }

  /** What the receptionist's phone line is now: its carrier, its number and which keys are still missing. */
  async function lineOf(registry: Registry, slug: Slug) {
    const read = await receptionistSettings(home, slug);
    if (!read.ok) return undefined;
    const { adapters } = read.settings.document;
    const carrier = carriersOf(registry).find((one) => adapters.numbers?.id === one.numbers.id);
    const channel = adapters.channel?.id;
    const numberSettings = (adapters.numbers?.settings ?? {}) as Record<string, unknown>;
    const missing = async (adapter: AdapterDescriptor<string>, fields: KeyField[]) => {
      const out: KeyField[] = [];
      for (const field of fields) {
        const held = await services.wizard?.secretPresent(home, { slug, adapterId: adapter.id, name: field.name });
        if (held !== true && field.required) out.push(field);
      }
      return out;
    };
    const carrierKeys = carrier === undefined ? [] : keyFieldsOf(carrier.numbers);
    const typedOnce = new Set(carrierKeys.map((field) => field.name));
    return {
      carrier,
      /** Another channel the receptionist answers on (not a phone line): the page does not replace it. */
      otherChannel: channel !== undefined && !channel.startsWith('channel.phone-') ? channel : undefined,
      number: typeof numberSettings.e164 === 'string' ? numberSettings.e164 : undefined,
      carrierKeysMissing: carrier === undefined ? [] : await missing(carrier.numbers, carrierKeys),
      // The channel's own keys (a speech key, a signing key); those named as the carrier's are copied from it.
      channelKeysMissing:
        carrier === undefined
          ? []
          : await missing(
              carrier.channel,
              keyFieldsOf(carrier.channel).filter((field) => !typedOnce.has(field.name)),
            ),
    };
  }

  app.post(PHONE_ROUTE, { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const caller = deps.person(request, reply);
    if (caller === undefined) return reply;
    const registry = services.wizard?.registry;
    if (registry === undefined || services.phoneNumbers === undefined) return apiError(reply, 'unsupported_surface');
    const body = phoneBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look right. Check it and try again.');

    if (body.data.step === 'restart') {
      // Every receptionist's calls go through the one service: only somebody who reaches all of them restarts it.
      const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
      if (!slugs.every((slug) => caller.receptionists.includes(slug))) return apiError(reply, 'forbidden');
      if ((await liveCalls()) > 0) return { restarted: false, how: RESTART_WHILE_LIVE };
      if (services.restartService === undefined) {
        return { restarted: false, how: 'Stop Cardea where it runs and run cardea start again.' };
      }
      return services.restartService(home);
    }

    const slug = body.data.receptionist as Slug;
    if (!caller.receptionists.includes(slug)) return apiError(reply, 'forbidden');
    const inside = (await roleAudienceOf(home, slug)) === 'inside';
    const line = await lineOf(registry, slug);
    if (line === undefined) return apiError(reply, 'invalid_input', `There is no receptionist ${slug}.`);

    if (body.data.step === 'look') {
      return {
        receptionist: slug,
        inside,
        carriers: carriersOf(registry).map((one) => ({
          id: one.id,
          name: one.name,
          keys: keyFieldsOf(one.numbers),
        })),
        carrier: line.carrier?.id ?? null,
        number: line.number ?? null,
        carrier_keys_missing: line.carrierKeysMissing,
        channel_adapter: line.carrier?.channel.id ?? null,
        channel_keys_missing: line.channelKeysMissing,
        other_channel: line.otherChannel ?? null,
        can_restart: services.restartService !== undefined,
      };
    }

    // A phone number is a public line: an inside role is never given one.
    if (inside) return apiError(reply, 'forbidden', insideRoleRefusal(slug, 'giving it a phone line'));

    if (body.data.step === 'carrier') {
      const chosen = body.data;
      const carrier = carriersOf(registry).find((one) => one.id === chosen.carrier);
      if (carrier === undefined) return apiError(reply, 'invalid_input', 'Cardea does not know that phone company.');
      if (line.number !== undefined && line.carrier?.id !== carrier.id) {
        return apiError(
          reply,
          'invalid_input',
          `${slug} already has the number ${line.number}. Changing the phone company is done at a terminal.`,
        );
      }
      if (line.otherChannel !== undefined) {
        return apiError(
          reply,
          'invalid_input',
          `${slug} answers on ${line.otherChannel}. Replacing it with a phone line is done at a terminal.`,
        );
      }
      const fields = keyFieldsOf(carrier.numbers);
      const typed: [string, string][] = Object.entries(chosen.keys);
      const unknown = typed.find(([name]) => !fields.some((field) => field.name === name));
      if (unknown !== undefined) {
        return apiError(reply, 'invalid_input', `${carrier.name} takes no key named ${unknown[0]}.`);
      }
      const absent = fields.find((field) => field.required && chosen.keys[field.name] === undefined);
      if (absent !== undefined) return apiError(reply, 'invalid_input', `Paste the ${absent.label} too.`);
      // A refused key chooses nothing and stores nothing; a company that could not be asked does not stop them.
      let checked = false;
      if (carrier.numbers.guide !== undefined) {
        const result = await checkGuide(carrier.numbers.guide, chosen.keys, deps.fetch);
        if (result?.ok === false && result.redo > 0) {
          return apiError(reply, 'invalid_input', checkFailureLines(carrier.numbers.guide, result).join(' '));
        }
        checked = result?.ok === true;
      }
      const by = changedBy(caller);
      const read = await receptionistSettings(home, slug);
      const adapters = read.ok ? read.settings.document.adapters : {};
      const choose = async (capability: string, adapter: string) => {
        if (adapters[capability]?.id === adapter) return;
        const result = await services.setAdapter(home, { slug, capability, adapter, settings: {} }, by);
        if (!result.ok) throw new Error(result.reason);
      };
      try {
        await choose('numbers', carrier.numbers.id);
        await choose('channel', carrier.channel.id);
        // Calls are spoken by the carrier's own speech unless the receptionist already has a voice runtime.
        if (adapters.voice_runtime === undefined || adapters.voice_runtime === null) {
          await choose('voice_runtime', PHONE_PATH_ADAPTERS.voice_runtime as string);
        }
      } catch (error) {
        return apiError(reply, 'invalid_input', (error as Error).message);
      }
      // The keys go to the carrier's numbers adapter, and to its phone channel where it takes the same key.
      const channelNames = new Set(carrier.channel.secrets.map((secret) => secret.name));
      try {
        await deps.saveKeys(home, slug, carrier.numbers.id, new Map(typed));
        const shared = typed.filter(([name]) => channelNames.has(name));
        if (shared.length > 0) await deps.saveKeys(home, slug, carrier.channel.id, new Map(shared));
      } catch {
        // The store's own message is not passed on: it is about the value.
        return apiError(reply, 'invalid_input', 'That key cannot be kept: it holds a character a key never has.');
      }
      return { carrier: carrier.id, stored: true, checked };
    }

    if (line.carrier === undefined) return apiError(reply, 'invalid_input', 'Pick the phone company first.');
    if (line.carrierKeysMissing.length > 0) {
      return apiError(reply, 'invalid_input', `Paste the ${line.carrier.name} keys first.`);
    }
    const phone = services.phoneNumbers;

    if (body.data.step === 'numbers') {
      const { country: where, area_code } = body.data;
      try {
        const taken = await takenByOthers(slug);
        const owned = (phone.owned === undefined ? [] : await phone.owned(home, slug)).filter(
          (one) => !taken.has(one.e164),
        );
        const found = await phone.search(home, slug, {
          country: where,
          ...(area_code === undefined ? {} : { areaCode: area_code }),
          limit: 10,
        });
        const offers = found.filter((offer) => !taken.has(offer.e164));
        return {
          number: line.number ?? null,
          owned: owned.map((one) => ({ e164: one.e164 })),
          offers: offers.map((offer) => ({
            e164: offer.e164,
            ...(offer.locality === undefined ? {} : { locality: offer.locality }),
            monthly_price: offer.monthlyPrice === undefined ? null : { ...offer.monthlyPrice },
          })),
        };
      } catch (error) {
        return apiError(reply, 'invalid_input', carrierMessage(error));
      }
    }

    // step === 'buy': the person pressed Buy (or Use) on the confirmation that named this number and price.
    const e164 = normalisedNumber(body.data.number);
    if (e164 === undefined) return apiError(reply, 'invalid_input', 'That is not a phone number.');
    if (line.number !== undefined && line.number !== e164) {
      return apiError(reply, 'invalid_input', `${slug} already has the number ${line.number}; it gets no second one.`);
    }
    const other = (await takenByOthers(slug)).get(e164);
    if (other !== undefined) {
      return apiError(reply, 'invalid_input', `${e164} is ${other}'s number; one number rings one receptionist.`);
    }
    const by = changedBy(caller);
    let bought: Awaited<ReturnType<typeof phone.buy>>;
    try {
      bought = await phone.buy(
        home,
        slug,
        {
          e164,
          country: body.data.country,
          ...(body.data.owned ? { ownedOnly: true as const } : { price: body.data.price }),
        },
        by,
      );
    } catch (error) {
      return apiError(reply, 'invalid_input', carrierMessage(error));
    }
    // Pointing the number at this install; with a quick tunnel that happens when Cardea starts.
    let bound: 'now' | 'at_start' | 'failed';
    try {
      bound = (await phone.bind(home, slug)).bound;
    } catch {
      bound = 'failed';
    }
    return {
      number: bought.e164,
      how: bought.how,
      monthly_price: bought.monthlyPrice ?? null,
      bound,
      next: 'restart',
    };
  });
}
