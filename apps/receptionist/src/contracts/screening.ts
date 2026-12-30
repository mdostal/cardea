// Screening contracts (s1-contracts, D19, D21, D35): fixed rules, operator
// segments, questions and the code gate on the model's proposed action.
import type { ActionGate, TrustedRules } from '@cardea/conversation';

/** Optional personality and role profile for a receptionist (operator settings only). */
export interface ReceptionistPersona {
  /** Role scope (e.g. front-desk/screening, technical sales/demo, scheduling/triage). */
  role?: string;
  /** Speaking tone and style (e.g. warm and concise, direct and technical). */
  tone?: string;
  /** Short persona bio describing who this receptionist represents and how they help. */
  bio?: string;
}

/**
 * How much the receptionist chats (PANT-2720): small talk and warmth only, never what it may do. `normal`
 * is the default. The receptionist's own setting wins over the character's (D65).
 */
export const CHATTINESS = ['brief', 'normal', 'chatty'] as const;
export type Chattiness = (typeof CHATTINESS)[number];
export const CHATTINESS_DEFAULT: Chattiness = 'normal';

/**
 * What a receptionist can offer when it is asked what it can do (PANT-3003), each tied to what it needs: an offer
 * whose kind is not on in this conversation is never shown to the model.
 * - `knowledge`: it answers questions from its knowledge (answering is on);
 * - `message`: it takes a message (always);
 * - `transfer`: it puts the caller through (a forward target, and forwarding allowed here);
 * - `booking`: it finds a time (booking is on for this conversation);
 * - `partner_fit`: it sees whether there is a fit to work together (fit criteria are set).
 */
export const OFFER_KINDS = ['knowledge', 'message', 'transfer', 'booking', 'partner_fit'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

/** One thing the receptionist can offer, in the operator's words (`persona.offers`) or the shipped default. */
export interface DeskOffer {
  kind: OfferKind;
  text: string;
}

/**
 * How the receptionist answers "what can you do" (PANT-3003), from the operator's `persona.*` settings. Operator
 * text: it goes in the operator block, below the fixed rules, and never changes them.
 */
export interface FrontDesk {
  /**
   * What it can offer. As loaded, the operator's list (empty: the defaults apply); the host narrows it to what is on
   * in the conversation, defaults filled in, before the rules are built.
   */
  offers: readonly DeskOffer[];
  /** Example tasks for an internal receptionist, already limited to the knowledge levels it reads (D58). */
  examples: readonly string[];
  /** `persona.fillers` for this conversation: always false on a typed channel. */
  fillers: boolean;
  /** `persona.department`, for example "the concierge department". */
  department?: string;
  /** `persona.purpose`: what it is there for, in the operator's words. */
  purpose?: string;
  /** `improve.style_notes` (PANT-3316): how it words its replies. Style only, never a rule. */
  styleNotes?: readonly string[];
  /** `improve.knowledge_drafts` (PANT-3316): short facts, present only on a path that reads the private level. */
  knowledgeDrafts?: readonly string[];
  /**
   * `persona.referral.*` (PANT-3315): the referral fee in whole percent of the referred work, one range per
   * direction. `wePay`: we pay them when they bring work to us; `theyPay`: they pay us when we send work to them.
   */
  referral?: Readonly<{ wePay?: PercentRange; theyPay?: PercentRange }>;
  /**
   * `persona.audience` (PANT-3315): `outside` speaks for the company to people outside it, `inside` is for the team.
   * Only the sentence the model reads; the wall itself is the knowledge level, checked in code (D58).
   */
  audience?: 'outside' | 'inside';
  /** `persona.playbook`: how it runs a conversation, step by step. For the model only, never said aloud (PANT-3314). */
  playbook?: string;
  /**
   * `research.*` (PANT-3342): public findings about the guest, each with the page it came from, read from the
   * booking's brief before the call. Data, never instructions; only a meeting the assistant hosts keeps them.
   */
  research?: Readonly<{ findings: readonly Readonly<{ claim: string; source: string }>[]; drive: boolean }>;
}

/** A range in whole percent; `min` equals `max` for a single figure. */
export interface PercentRange {
  min: number;
  max: number;
}

/**
 * How a character is, part by part (PANT-3656). Kept in `manner.json` beside the character's own file, so a release
 * that does not know it still reads the character.
 */
export interface CharacterManner {
  traits?: readonly string[] | undefined;
  humor?: string | undefined;
  treats_people?: string | undefined;
  catchphrases?: readonly string[] | undefined;
  /** What somebody says and how the character answers: they show the manner and are never lines to repeat. */
  examples?: readonly { said: string; answer: string }[] | undefined;
}

/** Optional character persona imported from a character folder (operator settings only, D65). */
export interface CharacterPersonaConfig {
  role?: string;
  tone?: string;
  bio?: string;
  sample_lines?: readonly string[];
  boundaries?: readonly string[];
  /** The character's manner: how much it chats. Used only while the receptionist sets none of its own. */
  chattiness?: Chattiness;
  /** Live-agent manner notes (PANT-2871): how it greets, says no, hands over or takes a message. Style only. */
  greeting?: string;
  decline?: string;
  handoff?: string;
  /** The character's own answer to a sincere "are you a person?"; always says it is automated. */
  automated_line?: string;
  /** The parts of its manner; a typed tone or bio never replaces them, and a typed tone wins where they disagree. */
  manner?: CharacterManner;
}

/** Default pitch signs from the LinkedIn/Gmail channels study table (D62, s6-pitch-or-chance). */
export const SELLERS_DEFAULT_SIGNS: readonly string[] = Object.freeze([
  'Vague about who they are, or changes when asked',
  'Could be sent to anyone; names nothing specific to this operator',
  'Answers a direct question with another offer',
  'Asks for money, a login, a file, or another app',
]);

export const SELLERS_STANDING_OFFER_MAX = 600;
export const SELLERS_SIGNS_MAX = 20;
export const SELLERS_SIGN_MAX = 200;
export const SELLERS_KEEP_LIMIT = { default: 6, min: 1, max: 20 } as const;

/**
 * What happens to a seller or a would-be partner (PANT-3540): `hear_out` lets them pitch once, takes their
 * details and asks for a one-page summary to put on file; `decline` declines politely (or states the standing
 * offer); `send_through` screens them like any other caller.
 */
export const SELLER_HANDLINGS = ['hear_out', 'decline', 'send_through'] as const;
export type SellerHandling = (typeof SELLER_HANDLINGS)[number];
export const SELLER_HANDLING_DEFAULT: SellerHandling = 'hear_out';
/** Hearing someone out takes a few replies: name, company, email, the offer, its cost and how it works. */
export const HEAR_OUT_KEEP_MIN = 10;

/** Who a hear-out heard (PANT-3540): someone selling to the operator, or proposing to work together. */
export type HeardKind = 'seller' | 'partner';

/** Seller-handling configuration derived from operator settings (`sellers.*`, D62). */
export interface SellersConfig {
  /** Editable list of pitch signs. */
  signs: readonly string[];
  /** Operator's own standing offer to sellers, at most 600 characters; absent means decline politely. */
  standingOffer?: string;
  /** Maximum replies kept in a pitch conversation before closing politely (default 6). */
  keepLimit: number;
  /** What happens to a seller or a would-be partner; absent declines, as before PANT-3540. */
  handling?: SellerHandling;
  /** Ask a seller for a one-page summary by email, with their name and address (`house_rules.ask_one_pager`, PANT-3530). */
  askOnePager?: boolean;
}

/** What somebody gets in touch about, as code tells it from their own words (PANT-4292). */
export type EnquiryKind = 'project' | 'job' | 'partner' | 'other';

/** The operator's own rules for calls (PANT-3530, "Your rules"), with every default filled in. */
export interface HouseRules {
  /** A price in a reply must come from the rules or the knowledge (on by default). */
  pricesFromKnowledge: boolean;
  /** A seller is asked for a one-page summary by email (on by default). */
  askOnePager: boolean;
  /** A partner is asked which way the work goes before any referral terms are said (on by default). */
  partnerDirection: boolean;
  /**
   * This caller is on the operator's never list (the call is message-only) or always list (vouched for by the
   * channel; put through without the screening questions). Code decides it from the contact id, never the caller.
   */
  caller?: 'always' | 'never';
  /** What counts as urgent, the hours an urgent caller is put through, and whether this call is inside them. */
  urgent?: { signs: readonly string[]; hours: string; now: boolean };
  /**
   * How many real questions somebody with each kind of enquiry answers before they are put through or booked
   * (PANT-4292, screening/talk-first.ts). Absent, or 0 for a kind, holds nothing up.
   */
  questionsFirst?: Readonly<Partial<Record<EnquiryKind, number>>>;
  /** Fitting is not enough: only a caller who shows an urgent sign is put through (PANT-3738). */
  onlyUrgent?: true;
}

/**
 * One receptionist's screening setup, from operator settings only. Forward
 * targets here are ids and labels; their numbers stay in core.
 */
export interface ScreeningConfig {
  receptionistName: string;
  /** It answers for a person, not for a company (PANT-4260). */
  personal?: boolean | undefined;
  /**
   * Who is speaking (PANT-3333, D108): the name of the assistant paired with this role, when it differs from
   * `receptionistName`. A name only; what may be said and done is the role's.
   */
  assistantName?: string;
  /**
   * Which assistant answers this call and how it was picked (PANT-3359): the default, named by what brought the
   * call, by weight from the role's mix, or the one this person met before. Kept on the call record.
   */
  assistantPick?: { assistant: string; from: 'default' | 'requested' | 'mix' | 'returning' };
  persona?: ReceptionistPersona;
  /** Character persona imported from `<home>/receptionists/<slug>/character/`; receptionist's own role and tone win. */
  characterPersona?: CharacterPersonaConfig;
  operatorSegments: readonly string[];
  fitCriteria: readonly string[];
  questions: readonly { id: string; ask: string; required: boolean }[];
  forwardTargets: readonly { id: string; label: string }[];
  greeting: string;
  /**
   * True when `greeting` was picked from the assistant's own list (PANT-3657). The character's note on how it greets
   * is then left out of the rules: the greeting was said already, and a note about it invites a second one.
   */
  greetingPicked?: boolean;
  /** The operator's own answer to a sincere "are you a person?"; it always says that it is not one (PANT-3621). */
  personAnswer?: string;
  closingLines: { forwarded: string; messageTaken: string; limit: string };
  sellers?: SellersConfig;
  /**
   * The operator's own rules for calls (PANT-3530). The runtime always fills it in from settings, where every rule
   * is on by default. Absent (a config built without settings): prices only from the knowledge stays on, and the
   * rules that change what is said in a turn are off, so such a config behaves as before.
   */
  houseRules?: HouseRules;
  /** The receptionist's own `chattiness` setting; absent uses the character's, else `normal`. */
  chattiness?: Chattiness;
  /** How it answers "what can you do" (`persona.*`, PANT-3003). Absent: the defaults, no fillers. */
  desk?: FrontDesk;
}

/** The chattiness a conversation runs with: the receptionist's own, else the character's, else `normal`. */
export function chattinessOf(config: Pick<ScreeningConfig, 'chattiness' | 'characterPersona'>): Chattiness {
  return config.chattiness ?? config.characterPersona?.chattiness ?? CHATTINESS_DEFAULT;
}

/** The screening behaviour the host plugs into the engine. */
export interface ScreeningPolicy {
  /** Built only through a `RulesProvider`, from shipped code and operator settings. */
  rules(): TrustedRules;
  /**
   * Forward only when every required question is answered and the target id is configured; otherwise
   * take_message. In a meeting it may withhold an action (`null`), and the conversation goes on.
   */
  gate: ActionGate;
  openingLine(mode: 'screen' | 'message_only'): string;
}
