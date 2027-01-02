// The staged actions of the phone path (s1-wizard-e2e, D41, D45). The wizard's plan is pure and
// static, so the live work sits around apply:
//
//   before apply, at the terminal only   `chooseNumberAtTerminal`: checks the carrier account with
//                                        the credentials just typed (held in memory, never stored
//                                        here), lists or searches numbers, and has the operator
//                                        pick one; a purchase needs the number typed back.
//   after apply                          `runPhoneEffects`: stores how the install is reached,
//                                        makes the webhook route, finds or buys the number, stores
//                                        it and binds its webhook.
//
// The effects run after the receptionist and its secrets are committed, in an order that can be
// repeated: a number already stored is not looked up again, a number the account already owns is
// used and not bought, and binding the same address twice changes nothing. A failure leaves the
// receptionist as it is with its phone path pending; nothing is rolled back.
//
// Prices are shown exactly as the carrier reported them, or not at all. No credential is printed.
import type { Answers } from '@cardea/conversation';
import { type NumberOffer, type NumbersAdapter, NumbersError, type OwnedNumber } from '../contracts/numbers.js';
import { bindPhoneNumber } from '../phone/bind.js';
import { offerNow } from '../phone/look.js';
import { TUNNEL_PROVIDER_KEY } from '../phone/start-hook.js';
import { PUBLIC_BASE_URL_KEY } from '../phone/stored.js';
import type { RouteBindings } from '../public/binding.js';
import { LINK_REMOVED, REMOVED_PROVIDER } from '../tunnel/port.js';
import type { PlanField } from './plan.js';
import { WizardCancelled, type WizardPrompter } from './runner.js';
import { PHONE_NUMBER_KEY, type PhoneIntent } from './steps/phone.js';

/** The country searched when the operator named none. */
const DEFAULT_COUNTRY = 'US';
const SEARCH_LIMIT = 20;

export interface PhoneEffectDeps {
  /** The receptionist's numbers adapter, or `undefined` when its settings name none. */
  numbers?: NumbersAdapter;
  /** The number already stored in the receptionist's settings, when one is. */
  stored: { numberId?: string; e164?: string };
  receptionistId: string;
  bindings: Pick<RouteBindings, 'bindRoute'>;
  install: { get(key: string): Promise<string | undefined>; set(key: string, value: string): Promise<void> };
  /** Pin a first-match offer before rent, so a lost response cannot authorize a different number. */
  rememberOffer?(e164: string): Promise<void>;
  /** Stores the number in the receptionist's settings. */
  saveNumber(number: OwnedNumber): Promise<void>;
  /** Records an old line that forwards to `own` (s11-one-phone); answers the lines to show for it. */
  addExisting?(e164: string, own: string): Promise<string[]>;
}

export type PhoneEffectResult =
  { ok: true; lines: string[] } | { ok: false; reason: string; lines: string[]; gone?: boolean };

function price(offer: NumberOffer, numbers: NumbersAdapter): string {
  return offer.monthlyPrice === undefined
    ? numbers.pricesOnRequest
      ? 'the carrier quotes number prices on request'
      : 'the monthly price is shown by the carrier'
    : `${offer.monthlyPrice.amount} ${offer.monthlyPrice.currency} a month, as the carrier reports it`;
}

/** A failure in words Cardea wrote: a carrier error's own message, never anything the carrier sent. */
function reasonOf(error: unknown): string {
  if (error instanceof NumbersError) return error.message;
  return `an unexpected ${error instanceof Error ? error.name : 'failure'} while setting up the number`;
}

async function findOrBuy(
  numbers: NumbersAdapter,
  intent: PhoneIntent['number'],
  lines: string[],
  rememberOffer: PhoneEffectDeps['rememberOffer'],
): Promise<OwnedNumber> {
  const target = intent.e164;
  if (target !== undefined) {
    // Looked up before anything is bought: a number the account already owns is never bought again.
    const owned = (await numbers.list()).find((number) => number.e164 === target);
    if (owned !== undefined) {
      lines.push('phone number: the number is on the account already and is used as it is.');
      return owned;
    }
    if (intent.choice === 'use_existing') {
      throw new NumbersError('not_found', `The number named in ${PHONE_NUMBER_KEY} is not on this carrier account.`);
    }
  }
  const country = intent.country ?? DEFAULT_COUNTRY;
  const areaCode = intent.areaCode === undefined ? {} : { areaCode: intent.areaCode };
  const offer =
    target === undefined
      ? (await numbers.search({ country, ...areaCode, limit: SEARCH_LIMIT })).offers[0]
      : await offerNow(numbers, country, target);
  if (offer === undefined) {
    throw new NumbersError(
      'not_found',
      target === undefined
        ? 'The search found no number to buy; try another country or area code.'
        : `The number named in ${PHONE_NUMBER_KEY} is not on offer any more; choose another.`,
    );
  }
  // The confirmation is the number itself: named by the operator, or the first match a script asked for.
  if (target === undefined) await rememberOffer?.(offer.e164);
  const bought = await numbers.buy(offer.offerId, { e164: offer.e164 });
  lines.push(`phone number: bought (${price(offer, numbers)}).`);
  return bought;
}

/** Carries out what setup was asked to do about the phone path. Never throws. */
export async function runPhoneEffects(deps: PhoneEffectDeps, intent: PhoneIntent): Promise<PhoneEffectResult> {
  const lines: string[] = [];
  try {
    // A phone setup stored by a version before 0.1.3 may still name the changing link (D264). The install's
    // present choice is used in its place; while that too is the changing link, nothing is written.
    let provider: string | undefined = intent.publicAddress.provider;
    if (provider === REMOVED_PROVIDER) {
      provider = await deps.install.get(TUNNEL_PROVIDER_KEY);
      if (provider !== 'tailscale' && provider !== 'own_url') return { ok: false, lines, reason: LINK_REMOVED };
      lines.push(
        `public address: the ${provider === 'own_url' ? 'https address of your own' : 'free fixed address'} chosen since is kept.`,
      );
    } else {
      await deps.install.set(TUNNEL_PROVIDER_KEY, intent.publicAddress.provider);
      if (provider === 'own_url' && intent.publicAddress.url !== undefined) {
        await deps.install.set(PUBLIC_BASE_URL_KEY, intent.publicAddress.url);
        lines.push('public address: your own https address is stored.');
      } else {
        lines.push('public address: a free fixed address through Tailscale, published by cardea start.');
      }
    }

    if (intent.number.choice === 'skip') {
      lines.push('phone number: none chosen; calls cannot arrive until one is.');
      return { ok: true, lines };
    }
    const { numbers } = deps;
    if (numbers === undefined) {
      return { ok: false, lines, reason: 'no carrier is set up for numbers (the numbers adapter is not chosen)' };
    }

    let number: OwnedNumber | undefined =
      deps.stored.numberId !== undefined && deps.stored.e164 !== undefined
        ? { numberId: deps.stored.numberId, e164: deps.stored.e164 }
        : undefined;
    if (number === undefined) {
      number = await findOrBuy(numbers, intent.number, lines, deps.rememberOffer);
      // Stored at once, so a later failure cannot lead to a second purchase.
      await deps.saveNumber(number);
    } else {
      lines.push('phone number: already set up.');
    }
    for (const e164 of intent.existing ?? []) {
      if (deps.addExisting !== undefined) lines.push(...(await deps.addExisting(e164, number.e164)));
    }

    const publicBaseUrl = await deps.install.get(PUBLIC_BASE_URL_KEY);
    if (provider === 'own_url' && publicBaseUrl !== undefined) {
      await bindPhoneNumber(
        { bindings: deps.bindings, numbers },
        { receptionistId: deps.receptionistId, numberId: number.numberId, publicBaseUrl },
      );
      lines.push('webhook: the number is bound to the public address.');
    } else {
      // The route exists now; the fixed address is published, and bound, when the service starts.
      await deps.bindings.bindRoute(
        { receptionistId: deps.receptionistId },
        numbers.channelId ?? 'channel.phone-twilio',
      );
      lines.push('webhook: bound by cardea start, once the fixed address is published.');
    }
    return { ok: true, lines };
  } catch (error) {
    const gone = error instanceof NumbersError && error.kind === 'not_found' && intent.number.choice !== 'use_existing';
    return { ok: false, lines, reason: reasonOf(error), ...(gone ? { gone } : {}) };
  }
}

const choiceField = (name: string, label: string, choices: readonly string[]): PlanField => ({
  name,
  label,
  kind: 'choice',
  required: true,
  choices: [...choices],
});

/**
 * The pre-apply action at the terminal: the operator picks the number. Read-only at the carrier
 * (account check, list, search); nothing is bought here. Returns the number in international form,
 * or throws `WizardCancelled` when the operator does not confirm.
 */
export async function chooseNumberAtTerminal(
  prompter: WizardPrompter,
  numbers: NumbersAdapter,
  intent: PhoneIntent['number'],
): Promise<string> {
  const account = await numbers.connect();
  prompter.step('Phone number', `Carrier account: ${account.accountLabel}.`);
  if (account.trial) {
    prompter.say([
      'This is a trial account: callers first hear the carrier’s trial notice, it rings only numbers verified on the account, and it may own one number.',
    ]);
  }
  if (intent.choice === 'use_existing') {
    const owned = await numbers.list();
    if (owned.length === 0) {
      throw new NumbersError('not_found', 'This carrier account owns no number yet; choose search_and_buy instead.');
    }
    return String(
      await prompter.ask(
        choiceField(
          PHONE_NUMBER_KEY,
          'Number to use',
          owned.map((number) => number.e164),
        ),
        () => undefined,
      ),
    );
  }
  const { offers } = await numbers.search({
    country: intent.country ?? DEFAULT_COUNTRY,
    ...(intent.areaCode === undefined ? {} : { areaCode: intent.areaCode }),
    limit: SEARCH_LIMIT,
  });
  if (offers.length === 0) {
    throw new NumbersError('not_found', 'The search found no number to buy; try another country or area code.');
  }
  prompter.say(
    offers.map((offer) => `${offer.e164}${offer.locality ? `  ${offer.locality}` : ''}  ${price(offer, numbers)}`),
  );
  const picked = String(
    await prompter.ask(
      choiceField(
        PHONE_NUMBER_KEY,
        'Number to buy',
        offers.map((offer) => offer.e164),
      ),
      () => undefined,
    ),
  );
  const typed = await prompter.ask(
    {
      name: 'phone.confirm',
      label: `Type ${picked} to buy it (it is charged monthly by the carrier)`,
      kind: 'text',
      required: true,
    },
    () => undefined,
  );
  if (String(typed).trim() !== picked) {
    prompter.problem(['The number typed does not match. Nothing was bought.']);
    throw new WizardCancelled();
  }
  return picked;
}

/** True when the terminal still has to choose the number these answers leave open. */
export function numberLeftOpen(answers: Answers): boolean {
  const number = answers[PHONE_NUMBER_KEY];
  return number === undefined || number === '';
}
