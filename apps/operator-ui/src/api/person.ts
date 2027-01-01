// What a signed-in person does in this browser and no operation can (D110): decide a waiting change, give the
// install's model its key, give a receptionist's other keys (PANT-3412), and link the install's Flayr account (s20-flayr-link). The routes take the browser
// session only, so an API token, the setup chat or MCP cannot use them. A key goes out once, in the body of one
// request, and no answer ever holds it; a linked Flayr key never reaches the browser at all.

import { OperationError } from './client';
import type { Untrusted } from './operations';
import { address } from './place';
import type { Session } from './session';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
export const FLAYR_ROUTE = '/api/v1/ui/flayr';
export const KEY_ROUTE = '/api/v1/ui/key';
export const BOOKING_ROUTE = '/api/v1/ui/booking';
export const PHONE_ROUTE = '/api/v1/ui/phone';
export const OPERATOR_PHONE_ROUTE = '/api/v1/ui/operator-phone';
export const DEVICE_ROUTE = '/api/v1/ui/device';
/** Approves the code a Google Meet side panel shows (PANT-4315). */
export const PANEL_ROUTE = '/api/v1/ui/panel';
export const GOOGLE_ROUTE = '/api/v1/ui/google';
export const INSTALLS_ROUTE = '/api/v1/ui/installs';

/** One Cardea on this computer (PANT-3663, D140): a name and a local address, nothing else. */
export interface InstallEntry {
  name: string;
  address: string;
}

/**
 * The other Cardeas of this computer. `shown: false` for a browser elsewhere, or a session that reaches only some
 * receptionists: it is told nothing about them.
 */
export type Installs =
  | { shown: false }
  | { shown: true; here: { name: string | null; address: string }; others: InstallEntry[]; can_add: boolean };

/** A new organisation: its setup page to open, or, where it was not started by itself, the command that starts it. */
export type NewOrganisation =
  | { state: 'ready' | 'slow'; name: string; address: string; page: string }
  | { state: 'terminal'; name: string; address: string; page: string; command: string };

/** The install's one Google client and sign-in (PANT-3661), as far as this session reaches. */
export interface GoogleState {
  client: boolean;
  client_id: string | null;
  granted: boolean;
  /** This session reaches every receptionist, so it may give the client or remove the connection. */
  may_change: boolean;
  /** The exact return address Google must allow; null when the page was not opened from an address Cardea knows. */
  redirect_uri: string | null;
  /** The return address is 127.0.0.1, which a Desktop app client allows without listing it. */
  ready: boolean;
  /** What to list at Google when it is not 127.0.0.1. */
  register: string | null;
  /** The numbered steps to make the client, shown until it is given. `copy` is the exact text to copy. */
  steps: { text: string; url?: string; copy?: string | null }[];
  /** Started and not come back: most likely Google refused the return address. */
  problem: string | null;
  /** The quick way instead: Cal.com. */
  quick: string;
  /** Google Meet's own transcripts, each a right of its own (PANT-4313): reading them, and having Google write them. */
  transcripts: { read: boolean; auto: boolean; steps: { text: string; url?: string }[] };
  receptionists: {
    slug: string;
    reading: boolean;
    booking: boolean;
    /** It reads those transcripts, and its order for Google Meet asks for them. */
    transcripts: boolean;
    transcripts_in_order: boolean;
  }[];
  /** The account name came from Google. */
  untrusted: { account: string | null };
}

/** Connecting: Google's own page to go to, or, already granted, the receptionists it was set up for. */
export type GoogleConnected =
  | { consent_url: string }
  | { connected: string[]; failed: { receptionist: string; problem: string }[]; untrusted: { account: string | null } };

/** What "Add a device" answers (PANT-3603). `elsewhere`: this browser is not on the computer Cardea runs on. */
export type NewDevice =
  | { state: 'elsewhere' | 'no_address' }
  | { state: 'ready'; code: string; minutes: number; address: string; qr: string[] };

/** The one number Cardea may ring by itself (PANT-3665). Numbers come back masked. */
export interface OperatorPhone {
  number: string | null;
  /** Typed, but no call to it was answered yet. */
  waiting: string | null;
  /** Who holds the call; null lets Cardea choose. */
  role: string | null;
  roles: string[];
  agents: boolean;
  update_at: string | null;
  /** What keeps a call from being placed now, in the server's words. */
  problem: string | null;
  /** The last call. What was said is outside text. */
  last: {
    purpose: 'confirm' | 'status';
    state: string;
    at: string;
    lines: { who: 'operator' | 'assistant'; text: string }[];
    follow_ups: { kind: 'question' | 'note'; text: string }[];
  } | null;
}
export type OperatorPhoneAsk = { number: string } | { call: 'now' } | { role: string | null } | { agents: boolean };

/** A phone company this page can connect, with the keys it asks for. */
export interface PhoneCompany {
  id: string;
  title: string;
  about: string;
  /** What the company usually charges, in the server's words; null when it is not known. */
  cost: string | null;
  keys: KeyField[];
}

/** How one receptionist's phone line stands (PANT-3453). */
export interface PhoneLine {
  /** It works for the team only, so it gets no phone number. */
  inside: boolean;
  company: string | null;
  connected: boolean;
  /** The company and its keys are here, but nobody would hear a call yet: one more press on Connect. */
  unfinished: boolean;
  number: string | null;
  ready: boolean;
  restart_needed: boolean;
  can_restart: boolean;
  problem: string | null;
  companies: PhoneCompany[];
}

export interface PhoneOffer {
  number: string;
  /** The number as people write it. */
  written: string;
  /** Town and state, as far as the company says. */
  place: string | null;
  price: { amount: string; currency: string } | null;
  /** What the company asks once, when the number is bought. */
  one_off: { amount: string; currency: string } | null;
  calls: boolean;
  /** Null when the company does not say. */
  texts: boolean | null;
  /** What the company demands before the number can be used. */
  needs: 'address' | 'address_in_country' | 'address_in_town' | 'address_abroad' | 'papers' | 'terms' | null;
}

/** A typical minute of call, in US dollars (PANT-3715). */
export interface PhoneMinute {
  calls: string;
  company: string;
  speech_included: boolean;
  speech: { amount: string; by: string } | null;
  as_of: string;
}

/** How to look for numbers. With nothing set, the look starts near the company. */
export interface PhoneAsk {
  country?: string;
  area_code?: string;
  town?: string;
  region?: string;
  /** Digits, or a word whose letters stand for the digits on the phone keys. */
  contains?: string;
  toll_free?: boolean;
  /** `more` of the answer before, with the rest the same. */
  more?: string;
}

/** A place that has numbers, near one that has none. */
export interface PhoneNearby {
  area_code: string | null;
  town: string | null;
  region: string | null;
}

/** The numbers a person picks from. Names of places come from the phone company and are shown as text. */
export interface PhoneNumbers {
  account: string;
  trial: boolean;
  owned: string[];
  offers: PhoneOffer[];
  prices_on_request: boolean;
  /** What a minute of call typically costs on this company, from Cardea's dated list prices; null when unknown. */
  minute?: PhoneMinute | null;
  /** Set when the company may have more. */
  more: string | null;
  /** What was searched, in one spelling. */
  asked: {
    country: string;
    area_code: string | null;
    town: string | null;
    region: string | null;
    contains: string | null;
    toll_free: boolean;
  };
  /** Set when the search started near the company by itself: what that was read from. */
  near: { from: 'phone' | 'address' | null; town: string | null } | null;
  /** The ways this phone company can search in this country. */
  filters: {
    area_code: boolean;
    town: boolean;
    region: boolean;
    town_needs_region: boolean;
    contains: boolean;
    toll_free: boolean;
  };
  /** Only when nothing was found. */
  nearby: PhoneNearby[];
}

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
  /** Why it can no longer be approved, in Cardea's words; it can only be removed. */
  outdated?: string;
  /** Cannot be approved through the shared page of several companies (s51); says where it is done. */
  not_here?: string;
  /** The keys the person approving types with it (PANT-3412); absent or empty when it takes none. */
  keys?: KeyField[];
  /** Connecting Gmail (PANT-3413): where Google sends the person back after its consent page. */
  google_consent?: GoogleConsent;
  /** Which helper asked; null when it is not known (PANT-3542). */
  asked_by?: string | null;
  /** What it would change was changed since it was asked (PANT-3542): both values, seen before Approve. */
  changed?: TargetChanged;
}

/** A value changed since the request was made: what it was then and is now; null when it was not set. */
export interface TargetChanged {
  name: string;
  before: string | null;
  now: string | null;
  /** Both values in plain words. */
  text: string;
}

/** How each approval of one Approve-all went; each was applied and recorded on its own (PANT-3542). */
export interface ApprovedAll {
  approved: number;
  results: { id: string; ok: boolean; message?: string }[];
}

/** The new request made by Ask again; it still needs approving. */
export interface AskedAgain {
  asked_again: true;
  id: string;
  summary: string;
  expires_at: string;
}

/** Google's consent for a Gmail or Google Calendar connection, approved in this browser (PANT-3413, PANT-3414). */
export interface GoogleConsent {
  /** The address Google sends the person back to; null when this page's address is not one Cardea serves. */
  redirect_uri: string | null;
  /** True on http://127.0.0.1 (or [::1]), which a Google Desktop client accepts as it is. */
  ready: boolean;
  /** What to register in Google Cloud first, in plain words; null when ready. */
  register: string | null;
  /** Google cannot come back to the page of several companies; `register` says where it works (s51). */
  not_here?: boolean;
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
  /** `link`: the provider's page where the key is made. */
  keys: { name: string; label: string; required: boolean; link?: string }[];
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

/** A pasted Flayr key (PANT-3536): kept, with how many characters it read; or not kept, as it can do more than read. */
export type FlayrKeyGiven = { stored: true; characters: number } | { stored: false; wide: true; scopes: string[] };

export interface FollowUpOffer {
  host?: string;
  available: boolean;
  times?: string[];
  booked?: boolean;
  link?: string;
}
/** Who answers a phone number (PANT-3521). What is left out stays as it is. */
export interface PhoneAnswer {
  receptionist: string;
  assistant?: string;
  /** Others that take turns with it, when the receptionist picks by weight. */
  others?: string[];
  label?: string;
}
/** A booking account the page connects from a key: Cal.com or Calendly. */
export interface BookingProvider {
  id: 'calcom' | 'calendly';
  title: string;
  key: KeyField;
  /** How to get the key, in order. */
  steps: { text: string; url?: string }[];
  cost: string | null;
}
export interface BookingState {
  connected: { provider: string | null; title: string; event: string | null; time_zone: string } | null;
  providers: BookingProvider[];
  /** Accounts in use already, which another assistant can use without its key typed again. */
  accounts: { receptionist: string; provider: string; title: string }[];
  time_zone: string;
}
/** An account whose key worked: what it offers, waiting ten minutes for the choice. */
export interface BookingAccountTried {
  tried: string;
  provider: BookingProvider['id'];
  time_zone: string;
  untrusted: {
    events: { id: string; title: string; minutes: number; page: string | null }[];
    hours: { days: string[]; from: string; to: string }[];
  };
}
export interface PersonClient {
  /** The calendar people book on: what is connected and what can be. */
  booking(receptionist: string): Promise<BookingState>;
  /** Tries a key by asking the account for its event types. Stores nothing. */
  tryBookingAccount(
    receptionist: string,
    account: { provider: BookingProvider['id']; key: string; server?: string; paid_plan?: boolean },
  ): Promise<BookingAccountTried>;
  sameBookingAccount(receptionist: string, sameAs: string): Promise<BookingAccountTried>;
  /** The next free times the account gives for an event type. */
  bookingTimes(receptionist: string, tried: string, event: string, timeZone: string): Promise<string[]>;
  /** Stores it for this receptionist and the others named; the ones it was connected for. */
  connectBooking(
    receptionist: string,
    tried: string,
    choice: { event: string; time_zone: string; also: readonly string[] },
  ): Promise<string[]>;
  /** A one-time code for another device, with the page it opens. */
  addDevice(): Promise<NewDevice>;
  /** Gives the browser whose Google Meet panel shows this code a pass for one receptionist's panel. */
  approvePanel(receptionist: string, code: string): Promise<void>;
  /** The other Cardeas of this computer, for the company menu. */
  installs(): Promise<Installs>;
  /** Makes a new, empty Cardea for another organisation on this computer. */
  addOrganisation(name: string): Promise<NewOrganisation>;
  /**
   * Which separate Cardeas answer at their local address within a second, by address (PANT-3702); asked after the
   * list is shown, so the menu never waits for it. Empty where this browser is not shown the list.
   */
  checkInstalls(): Promise<Record<string, boolean>>;
  /** Takes one separate Cardea that does not answer off the list, and only its entry; gives the list that is left. */
  forgetInstall(address: string): Promise<InstallEntry[]>;
  removeSetupHelper(created: string, interview: string): Promise<{ removed: true }>;
  setupFollowUp(slug: string, choice?: { start: string; email: string }): Promise<FollowUpOffer>;
  look(id: string): Promise<WaitingChange>;
  /**
   * Applies it; what the operation answered. Connecting Gmail answers Google's consent page instead, and the change
   * is applied once Google sends the person back; `registered` says the person listed a non-127.0.0.1 return address.
   */
  approve(
    id: string,
    keys?: Record<string, string>,
    options?: { registered?: boolean; changedSeen?: boolean },
  ): Promise<Approved>;
  refuse(id: string): Promise<void>;
  /** Approves several waiting changes one helper asked for; each is applied and recorded on its own. */
  approveAll(ids: readonly string[]): Promise<ApprovedAll>;
  /** Asks again for a change whose request ran out: a new request that still needs approving. */
  askAgain(id: string): Promise<AskedAgain>;
  providers(): Promise<ModelProvider[]>;
  /** Stores the model and its key, then asks the model one short thing; why it did not answer, if it did not. */
  giveModel(given: ModelGiven): Promise<{ answers: boolean; problem?: string }>;
  /** Asks Flayr for a link code; Cardea polls Flayr and stores the key itself. */
  startFlayrLink(): Promise<FlayrLinkStarted>;
  flayrLinkState(id: string): Promise<FlayrLinkState>;
  /**
   * Tries a pasted Flayr read key with one read and keeps it as the install's Flayr key; a refused key is not kept.
   * A key Flayr says can do more than read is kept only with `wide`.
   */
  giveFlayrKey(key: string, wide?: boolean): Promise<FlayrKeyGiven>;
  google(): Promise<GoogleState>;
  /** Gives the install's Google client once, for every receptionist. */
  giveGoogleClient(clientId: string, clientSecret: string): Promise<GoogleState>;
  /** `registered` says the person listed a return address other than 127.0.0.1 at Google. */
  connectGoogle(receptionists: readonly string[], registered?: boolean): Promise<GoogleConnected>;
  /** Gives the grant up at Google and takes Google away from every receptionist. */
  removeGoogle(): Promise<{ removed: string[] }>;
  /** Asks Google for the right to read Google Meet's transcripts, or to have it write them by itself. */
  askMeetRight(right: { read: readonly string[] } | 'auto', registered?: boolean): Promise<{ consent_url: string }>;
  removeMeetTranscripts(): Promise<{ removed: string[] }>;
  phoneLine(receptionist: string): Promise<PhoneLine>;
  /** The operator's own phone: as it stands, or after one change or call. */
  operatorPhone(ask?: OperatorPhoneAsk): Promise<OperatorPhone>;
  /** Checks the company's keys and connects it. Buys nothing. */
  connectPhone(receptionist: string, company: string, keys: Record<string, string>): Promise<PhoneLine>;
  /** The numbers the account has and the ones on offer. Buys nothing. */
  phoneNumbers(receptionist: string, look: PhoneAsk): Promise<PhoneNumbers>;
  /** Takes a number the account already has. */
  takePhoneNumber(receptionist: string, number: string): Promise<PhoneLine>;
  /** Buys exactly this number: the phone company charges for it each month. */
  buyPhoneNumber(receptionist: string, number: string): Promise<PhoneLine>;
  /** Says who answers a number from now on; naming another receptionist moves it there. */
  answerPhoneNumber(receptionist: string, number: string, answer: PhoneAnswer): Promise<void>;
  /** Cardea answers it no more. The phone company goes on charging until it is cancelled there. */
  letPhoneNumberGo(receptionist: string, number: string): Promise<void>;
  /** Asks the phone company again to send its calls here. Buys nothing. */
  reconnectPhoneNumber(receptionist: string, number: string): Promise<void>;
  /** Turns the phone company's registered-name lookup for a number on or off; it bills each call while on. */
  lookUpNames(receptionist: string, number: string, on: boolean): Promise<void>;
  /** Restarts Cardea; false when it must be restarted by hand. */
  restart(receptionist: string): Promise<boolean>;
  /** The keys a receptionist's carrier, calendar, joiner or channel takes. */
  adapterKeys(receptionist: string, adapter: string): Promise<AdapterKeys>;
  /** Checks the keys with the provider where it can, then stores them; nothing is stored when one is wrong. */
  giveKeys(
    receptionist: string,
    adapter: string,
    keys: Record<string, string>,
  ): Promise<{ stored: true; checked: boolean; note?: string }>;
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
      response = await doFetch(address(route), {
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
      const code = answer?.error?.code ?? (response.status === 413 ? 'too_large' : 'bad_response');
      throw new OperationError(
        code,
        answer?.error?.message ||
          (code === 'too_large'
            ? 'The company did not take all of this. It may be too large.'
            : 'That did not work. Try again.'),
        response.status,
      );
    }
    return answer;
  }

  return {
    addDevice: () => post<NewDevice>(DEVICE_ROUTE, {}),
    approvePanel: async (receptionist, code) => void (await post(PANEL_ROUTE, { receptionist, code })),
    installs: () => post<Installs>(INSTALLS_ROUTE, {}),
    addOrganisation: async (name) => {
      const answer = await post<{ shown: false } | { shown: true; added: NewOrganisation }>(INSTALLS_ROUTE, {
        add: name,
      });
      if (!answer.shown) throw new OperationError('elsewhere', 'Add a company on the computer Cardea runs on.', 200);
      return answer.added;
    },
    checkInstalls: async () => {
      const answer = await post<{ shown: false } | { shown: true; running: Record<string, boolean> }>(INSTALLS_ROUTE, {
        check: true,
      });
      return answer.shown ? answer.running : {};
    },
    forgetInstall: async (address) => {
      const answer = await post<{ shown: false } | { shown: true; others: InstallEntry[] }>(INSTALLS_ROUTE, {
        forget: address,
      });
      if (!answer.shown) throw new OperationError('elsewhere', 'Change this list on the computer Cardea runs on.', 200);
      return answer.others;
    },
    look: (id) => post<WaitingChange>(APPROVAL_ROUTE, { id, decision: 'show' }),
    approve: (id, keys, options) =>
      post<Approved>(APPROVAL_ROUTE, {
        id,
        decision: 'approve',
        ...(keys === undefined || Object.keys(keys).length === 0 ? {} : { keys }),
        ...(options?.registered === true ? { registered: true } : {}),
        ...(options?.changedSeen === true ? { changed_seen: true } : {}),
      }),
    refuse: async (id) => {
      await post(APPROVAL_ROUTE, { id, decision: 'refuse' });
    },
    approveAll: (ids) => post<ApprovedAll>(APPROVAL_ROUTE, { ids, decision: 'approve_all' }),
    askAgain: (id) => post<AskedAgain>(APPROVAL_ROUTE, { id, decision: 'ask_again' }),
    providers: async () => (await post<{ providers: ModelProvider[] }>(MODEL_ROUTE, {})).providers,
    giveModel: (given) => post(MODEL_ROUTE, given),
    startFlayrLink: () => post<FlayrLinkStarted>(FLAYR_ROUTE, {}),
    flayrLinkState: async (id) => (await post<{ state: FlayrLinkState }>(FLAYR_ROUTE, { id })).state,
    giveFlayrKey: (key, wide) =>
      post<FlayrKeyGiven>(KEY_ROUTE, {
        adapter: 'character.flayr',
        keys: { API_KEY: key },
        ...(wide === true ? { wide: true } : {}),
      }),
    removeSetupHelper: (created, interview) =>
      post<{ removed: true }>('/api/v1/ui/remove-setup-helper', { created, interview, confirm: 'remove' }),
    setupFollowUp: (slug, choice) => post<FollowUpOffer>('/api/v1/ui/setup-follow-up', { slug, choice }),
    booking: (receptionist) => post<BookingState>(BOOKING_ROUTE, { receptionist }),
    tryBookingAccount: (receptionist, account) =>
      post<BookingAccountTried>(BOOKING_ROUTE, { receptionist, ...account }),
    sameBookingAccount: (receptionist, sameAs) =>
      post<BookingAccountTried>(BOOKING_ROUTE, { receptionist, same_as: sameAs }),
    bookingTimes: async (receptionist, tried, event, timeZone) =>
      (await post<{ times: string[] }>(BOOKING_ROUTE, { receptionist, tried, event, time_zone: timeZone })).times,
    connectBooking: async (receptionist, tried, choice) =>
      (await post<{ connected: string[] }>(BOOKING_ROUTE, { receptionist, tried, ...choice, connect: true })).connected,
    operatorPhone: (ask) => post<OperatorPhone>(OPERATOR_PHONE_ROUTE, ask ?? {}),
    google: () => post<GoogleState>(GOOGLE_ROUTE, {}),
    giveGoogleClient: (clientId, clientSecret) =>
      post<GoogleState>(GOOGLE_ROUTE, { client_id: clientId, client_secret: clientSecret }),
    connectGoogle: (receptionists, registered) =>
      post<GoogleConnected>(GOOGLE_ROUTE, {
        connect: [...receptionists],
        ...(registered === true ? { registered: true } : {}),
      }),
    removeGoogle: () => post<{ removed: string[] }>(GOOGLE_ROUTE, { remove: true }),
    askMeetRight: (right, registered) =>
      post<{ consent_url: string }>(GOOGLE_ROUTE, {
        ...(right === 'auto' ? { transcripts_auto: true } : { transcripts: [...right.read] }),
        ...(registered === true ? { registered: true } : {}),
      }),
    removeMeetTranscripts: () => post<{ removed: string[] }>(GOOGLE_ROUTE, { transcripts_remove: true }),
    phoneLine: (receptionist) => post<PhoneLine>(PHONE_ROUTE, { receptionist }),
    connectPhone: (receptionist, company, keys) => post<PhoneLine>(PHONE_ROUTE, { receptionist, company, keys }),
    phoneNumbers: (receptionist, look) => post<PhoneNumbers>(PHONE_ROUTE, { receptionist, look }),
    takePhoneNumber: (receptionist, number) => post<PhoneLine>(PHONE_ROUTE, { receptionist, use: number }),
    buyPhoneNumber: (receptionist, number) => post<PhoneLine>(PHONE_ROUTE, { receptionist, buy: number }),
    answerPhoneNumber: async (receptionist, number, answer) => {
      await post(PHONE_ROUTE, { receptionist, number, answer });
    },
    letPhoneNumberGo: async (receptionist, number) => {
      await post(PHONE_ROUTE, { receptionist, number, let_go: true });
    },
    reconnectPhoneNumber: async (receptionist, number) => {
      await post(PHONE_ROUTE, { receptionist, number, connect: true });
    },
    lookUpNames: async (receptionist, number, on) => {
      await post(PHONE_ROUTE, { receptionist, number, name_lookup: on });
    },
    restart: async (receptionist) =>
      (await post<{ restarting: boolean }>(PHONE_ROUTE, { receptionist, restart: true })).restarting,
    adapterKeys: (receptionist, adapter) => post<AdapterKeys>(KEY_ROUTE, { receptionist, adapter }),
    giveKeys: (receptionist, adapter, keys) => post(KEY_ROUTE, { receptionist, adapter, keys }),
  };
}
