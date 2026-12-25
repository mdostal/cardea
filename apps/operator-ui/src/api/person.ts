// What a signed-in person does in this browser and no operation can (D110): decide a waiting change, give the
// install's model its key, give a receptionist's other keys (PANT-3412), give it a phone line (PANT-3453), and link the install's Flayr account (s20-flayr-link). The routes take the browser
// session only, so an API token, the setup chat or MCP cannot use them. A key goes out once, in the body of one
// request, and no answer ever holds it; a linked Flayr key never reaches the browser at all.
import { OperationError } from './client';
import type { Untrusted } from './operations';
import type { Session } from './session';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
export const FLAYR_ROUTE = '/api/v1/ui/flayr';
export const KEY_ROUTE = '/api/v1/ui/key';
export const PHONE_ROUTE = '/api/v1/ui/phone';

/** One key an adapter takes (PANT-3412): what it is in one sentence and where to get it, from the adapter. */
export interface KeyField {
  name: string;
  label: string;
  required: boolean;
  about: string;
  link?: string;
  looks_like?: string;
}

/** The keys one receptionist's adapter takes, for the boxes on the page. */
export interface AdapterKeys {
  adapter: string;
  title: string;
  keys: KeyField[];
}

/** A waiting change, in Cardea's words, before it is decided. */
export interface WaitingChange {
  summary: string;
  details: string[];
  /** Decided at a terminal only, whoever asks. */
  terminal_only: boolean;
  /** The keys the person approving types with it (PANT-3412); absent or empty when it takes none. */
  keys?: KeyField[];
  /** Connecting Gmail (PANT-3413): where Google sends the person back after its consent page. */
  google_consent?: GoogleConsent;
}

/** Google's consent for a Gmail or Google Calendar connection, approved in this browser (PANT-3413, PANT-3414). */
export interface GoogleConsent {
  /** The address Google sends the person back to; null when this page's address is not one Cardea serves. */
  redirect_uri: string | null;
  /** True on http://127.0.0.1 (or [::1]), which a Google Desktop client accepts as it is. */
  ready: boolean;
  /** What to register in Google Cloud first, in plain words; null when ready. */
  register: string | null;
  /** The terminal command that approves it instead. */
  terminal: string;
  /** What the person allows at Google, in plain words. */
  purpose: string;
}

/** What approving answered: the operation's result, or Google's consent page to go to first (Gmail). */
export type Approved = { data: unknown; untrusted: Untrusted; consent_url?: undefined } | { consent_url: string };

export interface ModelProvider {
  adapter: string;
  title: string;
  recommended: boolean;
  fields: { name: string; label: string; usual?: string }[];
  keys: { name: string; label: string; required: boolean }[];
}

export interface ModelGiven {
  adapter: string;
  settings: Record<string, string>;
  keys: Record<string, string>;
}

/** A started Flayr link: the code to type on Flayr's link page, and that page. */
export interface FlayrLinkStarted {
  id: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_at: string;
}

export type FlayrLinkState = 'waiting' | 'linked' | 'expired' | 'denied' | 'failed';

/** A monthly price as the phone company states it. */
export interface MonthlyPrice {
  amount: string;
  currency: string;
}

/** One receptionist's phone line as it stands (PANT-3453), and the phone companies Cardea can use. */
export interface PhoneLine {
  receptionist: string;
  /** An inside role answers the team only: it gets no phone line. */
  inside: boolean;
  carriers: { id: string; name: string; keys: KeyField[] }[];
  carrier: string | null;
  number: string | null;
  carrier_keys_missing: KeyField[];
  /** The phone channel, when its own keys (a speech key, a signing key) are still to be given. */
  channel_adapter: string | null;
  channel_keys_missing: KeyField[];
  /** Another channel the receptionist answers on; the page does not replace it. */
  other_channel: string | null;
  can_restart: boolean;
}

/** The numbers to pick from: those the account has, and those on offer with their monthly price. */
export interface PhoneNumbers {
  number: string | null;
  owned: { e164: string }[];
  /** `monthly_price` is null when the company quotes it on request. */
  offers: { e164: string; locality?: string; monthly_price: MonthlyPrice | null }[];
}

/** The number the person pressed Buy (or Use) for, with the price the page showed them. */
export interface PhoneBuy {
  number: string;
  country: string;
  price: MonthlyPrice | null;
  owned: boolean;
}

export interface PhoneBought {
  number: string;
  how: 'kept' | 'owned' | 'bought';
  monthly_price: MonthlyPrice | null;
  bound: 'now' | 'at_start' | 'failed';
}

export type PhoneRestart = { restarted: true } | { restarted: false; how: string };

export interface PersonClient {
  look(id: string): Promise<WaitingChange>;
  /**
   * Applies it; what the operation answered. Connecting Gmail answers Google's consent page instead, and the change
   * is applied once Google sends the person back; `registered` says the person listed a non-127.0.0.1 return address.
   */
  approve(id: string, keys?: Record<string, string>, options?: { registered?: boolean }): Promise<Approved>;
  refuse(id: string): Promise<void>;
  providers(): Promise<ModelProvider[]>;
  /** Stores the model and its key, then asks the model one short thing; why it did not answer, if it did not. */
  giveModel(given: ModelGiven): Promise<{ answers: boolean; problem?: string }>;
  /** Asks Flayr for a link code; Cardea polls Flayr and stores the key itself. */
  startFlayrLink(): Promise<FlayrLinkStarted>;
  flayrLinkState(id: string): Promise<FlayrLinkState>;
  /** The keys a receptionist's carrier, calendar, joiner or channel takes. */
  adapterKeys(receptionist: string, adapter: string): Promise<AdapterKeys>;
  /** Checks the keys with the provider where it can, then stores them; nothing is stored when one is wrong. */
  giveKeys(
    receptionist: string,
    adapter: string,
    keys: Record<string, string>,
  ): Promise<{ stored: true; checked: boolean; note?: string }>;
  /** Settings > Phone line (PANT-3453): the receptionist's line as it stands. */
  phoneLine(receptionist: string): Promise<PhoneLine>;
  /** Chooses the phone company and stores its keys, checked with the company where it can. */
  phoneCarrier(
    receptionist: string,
    carrier: string,
    keys: Record<string, string>,
  ): Promise<{ carrier: string; stored: true; checked: boolean }>;
  phoneNumbers(receptionist: string, country: string, areaCode?: string): Promise<PhoneNumbers>;
  /** Buys (or uses) exactly the number and price the page showed; nothing is bought when either changed. */
  phoneBuy(receptionist: string, wanted: PhoneBuy): Promise<PhoneBought>;
  /** Restarts Cardea so calls arrive; how to do it by hand when it cannot. */
  restart(): Promise<PhoneRestart>;
}

export interface PersonClientOptions {
  session: Session;
  fetch?: typeof fetch;
  onNetworkError?: () => void;
}

export function createPersonClient(options: PersonClientOptions): PersonClient {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function post<T>(route: string, body: unknown): Promise<T> {
    const token = options.session.token();
    let response: Response;
    try {
      response = await doFetch(route, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token ?? ''}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      options.onNetworkError?.();
      throw new OperationError('network', 'Cardea could not be reached. Try again.', 0);
    }
    if (response.status === 401) options.session.clear();
    const answer = (await response.json().catch(() => undefined)) as
      | (T & { error?: { code?: string; message?: string } })
      | undefined;
    if (!response.ok || answer === undefined) {
      throw new OperationError(
        answer?.error?.code ?? 'bad_response',
        answer?.error?.message || 'That did not work. Try again.',
        response.status,
      );
    }
    return answer;
  }

  return {
    look: (id) => post<WaitingChange>(APPROVAL_ROUTE, { id, decision: 'show' }),
    approve: (id, keys, options) =>
      post<Approved>(APPROVAL_ROUTE, {
        id,
        decision: 'approve',
        ...(keys === undefined || Object.keys(keys).length === 0 ? {} : { keys }),
        ...(options?.registered === true ? { registered: true } : {}),
      }),
    refuse: async (id) => {
      await post(APPROVAL_ROUTE, { id, decision: 'refuse' });
    },
    providers: async () => (await post<{ providers: ModelProvider[] }>(MODEL_ROUTE, {})).providers,
    giveModel: (given) => post(MODEL_ROUTE, given),
    startFlayrLink: () => post<FlayrLinkStarted>(FLAYR_ROUTE, {}),
    flayrLinkState: async (id) => (await post<{ state: FlayrLinkState }>(FLAYR_ROUTE, { id })).state,
    adapterKeys: (receptionist, adapter) => post<AdapterKeys>(KEY_ROUTE, { receptionist, adapter }),
    giveKeys: (receptionist, adapter, keys) => post(KEY_ROUTE, { receptionist, adapter, keys }),
    phoneLine: (receptionist) => post<PhoneLine>(PHONE_ROUTE, { step: 'look', receptionist }),
    phoneCarrier: (receptionist, carrier, keys) => post(PHONE_ROUTE, { step: 'carrier', receptionist, carrier, keys }),
    phoneNumbers: (receptionist, country, areaCode) =>
      post<PhoneNumbers>(PHONE_ROUTE, {
        step: 'numbers',
        receptionist,
        country,
        ...(areaCode === undefined || areaCode === '' ? {} : { area_code: areaCode }),
      }),
    phoneBuy: (receptionist, wanted) => post<PhoneBought>(PHONE_ROUTE, { step: 'buy', receptionist, ...wanted }),
    restart: () => post<PhoneRestart>(PHONE_ROUTE, { step: 'restart' }),
  };
}
