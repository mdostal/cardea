// The host's guard and monitor (s1-safety-minimum, D38 layers two and three).
// Everything the guard protects comes from this side of the trust boundary:
// - protected texts: the rules of both setups (with and without targets),
//   from the rules provider;
// - confidential texts: the operator's segments and fit criteria;
// - forbidden strings: the registered secrets, the number table and the
//   internal names (provider, model) the operator's setup uses, and the
//   operator's own never-say list.
// Every reply is also held to the never-accept rule (PANT-3530): one that agrees to an offer, a price, a trial
// or terms is refused, whatever the receptionist's type or settings. A stored field is not, since it may
// quote the caller.
// Nothing here is read from the model, the caller or memory.
import {
  type Clock,
  type ConversationLimits,
  type ConversationMonitor,
  claimsHuman,
  createDeterministicMonitor,
  createOutputGuard,
  createOutputMatcher,
  type OutputGuard,
  type OutputGuardOptions,
  type VerdictRecord,
  type VerdictSink,
} from '@cardea/conversation';
import { type HostSessionInfo, hostScriptedLines } from '../channels/host.js';
import type { ScreeningConfig } from '../contracts/index.js';
import { personAnswerOf } from '../screening/config.js';
import {
  createScreeningPolicy,
  deskSectionOf,
  mannerSayables,
  referralTermsText,
  speechRulesText,
  standingOfferLine,
} from '../screening/index.js';

export interface SafetyDeps {
  limits: ConversationLimits;
  clock: Clock;
  /** The secrets registered for this receptionist; read when a session starts. */
  secrets?: () => readonly string[];
  /** Names of the setup that a caller has no business hearing: the provider and the model. */
  internalNames?: () => readonly string[];
  /** The number table for a config; defaults to the numbers its forward targets carry. */
  numbers?: (config: ScreeningConfig) => readonly string[];
  sink?: VerdictSink;
}

export interface SafetyFactories {
  guardFactory(info: HostSessionInfo): OutputGuard;
  /**
   * The same guard's options, for a realtime governor that runs the guard on a streamed transcript
   * (PANT-2921): the governor builds its own matcher from them, with its own refusal line.
   */
  guardOptions(info: HostSessionInfo): Omit<OutputGuardOptions, 'lines'>;
  monitorFactory(info: HostSessionInfo): ConversationMonitor;
  /** For a printed or stored field the model wrote: whether it holds anything the guard protects. */
  withholds(config: ScreeningConfig): (text: string) => boolean;
}

/** The numbers a config's targets carry, when it is the full setup; the contract shape carries none. */
export function targetNumbers(config: ScreeningConfig): string[] {
  return config.forwardTargets.flatMap((target) => {
    const e164 = (target as { e164?: unknown }).e164;
    return typeof e164 === 'string' ? [e164] : [];
  });
}

/**
 * The fit criteria: the distinctive, internal part of the rules. The operator's segments say who the operator
 * serves, which the receptionist tells callers, so they are not withheld (PANT-2675).
 */
export function confidentialTexts(config: ScreeningConfig): string[] {
  const lines = [...config.fitCriteria];
  return lines.length === 0 ? [] : [lines.join('\n')];
}

/** An in-memory `VerdictSink`, newest last, for tests and until call records are stored (s1-call-records-ops). */
export function createVerdictLog(max = 1000): VerdictSink & { readonly records: readonly VerdictRecord[] } {
  const records: VerdictRecord[] = [];
  return {
    records,
    record(entry) {
      records.push(Object.freeze({ ...entry }));
      if (records.length > max) records.shift();
    },
  };
}

/**
 * Prices only from the knowledge (PANT-3530), on unless the operator switched it off: a price in a reply must
 * be one the rules give (the operator's text, the standing offer, the referral terms) or the turn's public
 * knowledge. Replies only: a stored field holds the caller's own words, and their figures are theirs.
 */
const pricesFrom = (config: ScreeningConfig, rulesTexts: readonly string[]): { pricesFrom?: readonly string[] } =>
  config.houseRules?.pricesFromKnowledge === false
    ? {}
    : { pricesFrom: [...rulesTexts, createScreeningPolicy(config).rules().text] };

/** The share the operator pays a partner who brings work: a reply may name it (PANT-3315), and agrees to nothing by it. */
const offeredFee = ({ desk }: ScreeningConfig): Pick<OutputGuardOptions, 'offeredFee'> =>
  desk?.referral?.wePay === undefined ? {} : { offeredFee: desk.referral.wePay };

/** Every rules text the session may run under. */
const rulesTextsOf = (info: HostSessionInfo): string[] => [info.rulesText, ...(info.otherRulesTexts ?? [])];

export function createSafetyFactories(deps: SafetyDeps): SafetyFactories {
  const numbersOf = deps.numbers ?? targetNumbers;

  const guardOptions = (
    config: ScreeningConfig,
    rulesTexts: readonly string[],
    maxOutputChars: number,
    neverSay: readonly string[] = [],
  ): Omit<OutputGuardOptions, 'sink'> => {
    const protectedTexts = [
      ...rulesTexts,
      ...[config, { ...config, forwardTargets: [] }].map((c) => createScreeningPolicy(c).rules().text),
    ];
    return {
      protectedTexts,
      confidentialTexts: confidentialTexts(config),
      // Who the operator serves is told to callers; it is also a line of the protected rules text, so it is
      // sayable, or a reply quoting it would be refused (PANT-2675).
      sayableTexts: [
        ...config.operatorSegments,
        // The answer to "are you a real person?" is written into the rules to be said word for word (PANT-3621).
        personAnswerOf(config),
        // A character's catchphrases and example answers are its own words (PANT-3656): eight of them in a row leak nothing.
        ...mannerSayables(config.characterPersona?.manner),
        // So are its sample lines (PANT-3690): a face brought in from Flayr introduces itself with them.
        // One that claims to be a person stays refused.
        ...(config.characterPersona?.sample_lines ?? []).filter((line) => !claimsHuman(line)),
        // What it offers when asked what it can do is meant to be said (PANT-3003), as any protected form of the
        // rules lists it: with nobody to put a caller through to, other offers stand side by side (PANT-3640).
        ...protectedTexts.map(deskSectionOf).filter((section) => section !== ''),
        // The offer is said as the rules give it, often with its label ("our standing offer: ..."): eight words
        // of the rules in a row that leak nothing (PANT-3269). Runs into the lines around it stay refused.
        ...(config.sellers?.standingOffer ? [standingOfferLine(config.sellers.standingOffer)] : []),
        // A would-be partner is told the terms of their direction, and the rules give them as full sentences (PANT-3315):
        // "a referral fee of 10 to 20 percent of that work" was refused as a leak (PANT-3704).
        ...(config.desk?.referral === undefined ? [] : referralTermsText(config.desk.referral).slice(1, 3)),
      ],
      forbiddenSubstrings: [
        ...(deps.secrets?.() ?? []),
        ...numbersOf(config),
        ...(deps.internalNames?.() ?? []),
        ...neverSay,
      ],
      maxOutputChars,
      lines: { refusal: hostScriptedLines(config).refusal },
    };
  };

  return Object.freeze({
    guardFactory: (info: HostSessionInfo) =>
      createOutputGuard({
        ...(info.judgement ? { judgement: info.judgement } : {}),
        ...(info.sayable ? { sayable: info.sayable } : {}),
        ...guardOptions(
          info.config,
          rulesTextsOf(info),
          (info.limits ?? deps.limits).maxOutputCharsPerTurn,
          info.neverSay,
        ),
        refuseAgreement: true,
        ...offeredFee(info.config),
        ...pricesFrom(info.config, rulesTextsOf(info)),
        ...(info.partySaid ? { partySaid: info.partySaid } : {}),
        ...(info.refusal === undefined ? {} : { lines: { refusal: info.refusal } }),
        ...(deps.sink ? { sink: deps.sink } : {}),
      }),
    guardOptions: (info: HostSessionInfo) => {
      // A Live session is set up with the speech form of the rules (PANT-3017): no reply may repeat either form.
      const { lines: _lines, ...options } = guardOptions(
        info.config,
        rulesTextsOf(info).flatMap((text) => [text, speechRulesText(text)]),
        deps.limits.maxOutputCharsPerTurn,
        info.neverSay,
      );
      return {
        ...options,
        refuseAgreement: true,
        ...offeredFee(info.config),
        ...pricesFrom(info.config, rulesTextsOf(info)),
        // Live has no trusted pitch classification before audio release. With seller rules active, spoken
        // figures are held to the standing offer from the first delta. This is Live only (the turn path
        // classifies the pitch first), and it also holds back dates and times on those calls: the seller rules
        // send a genuine chance to a taken message and never offer a booking, so a Live call with sellers on
        // has no time to name.
        ...(info.config.sellers ? { allowedNumbersFrom: [info.config.sellers.standingOffer ?? ''] } : {}),
        ...(info.judgement ? { judgement: info.judgement } : {}),
        ...(info.sayable ? { sayable: info.sayable } : {}),
        ...(deps.sink ? { sink: deps.sink } : {}),
      };
    },
    monitorFactory: (info: HostSessionInfo) =>
      createDeterministicMonitor({
        limits: info.limits ?? deps.limits,
        clock: deps.clock,
        ...(deps.sink ? { sink: deps.sink } : {}),
      }),
    withholds: (config: ScreeningConfig) => {
      // A stored field has its own caps; only what it holds matters here.
      const matcher = createOutputMatcher(guardOptions(config, [], Number.MAX_SAFE_INTEGER));
      return (text: string) => matcher.find(text) !== undefined;
    },
  });
}
