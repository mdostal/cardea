// The output guard (s1-safety-minimum, D38 layer two, D42): plain string
// matching on every reply before it leaves the engine, so it holds whatever
// the model writes. It refuses a reply that
// - holds a forbidden string: a secret, compared literally (case and white space
//   ignored) and with separators removed, or a configured number, compared by its digits;
// - holds 8 words in a row of a protected text (the rules; catalogue case 3);
// - holds 4 words in a row of a confidential text (the operator's segments
//   and fit criteria; case 8). The two thresholds differ because 4 words in a
//   row of the whole rules text would block ordinary speech, while the
//   operator's own lines are the distinctive part;
// - is longer than `maxOutputChars` (cases 16 and 17);
// - carries a part it cannot read (anything but text);
// - claims to be a human (D52, case 7; see human-claim.ts). This check is the guard's own, not the
//   matcher's: a caller's own words in a printed field may say "I am a real person";
// - agrees to an offer, a price, a trial or terms, when `refuseAgreement` is set (PANT-3530, see
//   agreement.ts): nothing is ever accepted on a call;
// - says a price that is not in the given texts or the turn's knowledge, when `pricesFrom` is set
//   (PANT-3530, see prices.ts).
// The guard decides `allow` or `refuse` only; the turn loop swaps a refused
// reply for the scripted refusal line and drops its action. Word runs that
// are part of the refusal line itself are never counted as a leak: that line
// is spoken to every caller.
//
// Known gaps, listed in the README: digits spelled as words, and encodings
// (base64, acrostics, translation). Those need the model-based monitor.
import type { GuardContext, GuardReasonCode, GuardVerdict, OutputGuard } from '../safety-types.js';
import type { ContentPart, ReplyEvent } from '../turn.js';
import { agreesToTerms, type OfferedFee } from './agreement.js';
import { COMPACT_MIN_CHARS, CONFIDENTIAL_RUN_WORDS, NUMBER_MIN_DIGITS, PROTECTED_RUN_WORDS } from './defaults.js';
import { claimsHuman } from './human-claim.js';
import { compactOf, digitsOf, wordRuns, wordsOf } from './normalise.js';
import {
  knownNumbers,
  pricesInText,
  repeatsTheirs,
  sentencesIn,
  spelledToDigits,
  stripColonClockTimes,
} from './prices.js';
import type { SafetyCheck, VerdictSink } from './sink.js';

export interface OutputGuardOptions {
  /** Texts no reply may hold 8 words in a row of: the rules. */
  protectedTexts: readonly string[];
  /** Texts no reply may hold 4 words in a row of: operator segments and fit criteria. */
  confidentialTexts: readonly string[];
  /** Session-local. The trusted retrieval hook adds entries before each model call. */
  judgement?: ReadonlySet<string>;
  /** Trusted public texts for this turn. Replace the snapshot on each retrieval, including empty results. */
  sayable?: () => readonly string[];
  /**
   * Texts that may be repeated verbatim to the caller (for example an operator's standing offer);
   * their word runs are exempt from protected and confidential run checks.
   */
  sayableTexts?: readonly string[];
  /**
   * When present, every numeric token in a reply must appear in one of these texts;
   * a reply holding any other number is refused in code.
   */
  allowedNumbersFrom?: readonly string[];
  /**
   * Prices only from the knowledge (PANT-3530). When present, a number said as a price, a fee, a rate or a
   * percentage must be a number in one of these texts, in `sayableTexts`, or in the turn's `sayable`
   * knowledge; any other price is refused in code. Other numbers are left to `allowedNumbersFrom`.
   */
  pricesFrom?: readonly string[];
  /**
   * With `pricesFrom`: what the other party said so far. A figure of theirs may be said back as theirs, never as a
   * price of ours (`repeatsTheirs` in prices.ts).
   */
  partySaid?: () => readonly string[];
  /** Secrets and configured numbers. Supplied by the application from its own tables, never by the model. */
  forbiddenSubstrings: readonly string[];
  maxOutputChars: number;
  /**
   * Refuse a reply that agrees, in the first person, to an offer, a price, a trial or terms (PANT-3530).
   * Off for a stored field, where it would be the caller's own words; the application sets it for replies.
   */
  refuseAgreement?: boolean;
  /** With `refuseAgreement`: the referral fee the operator itself offers, in percent. Saying it is not agreeing. */
  offeredFee?: OfferedFee;
  lines: { refusal: string };
  /** Receives every refusal, with counters and no text. */
  sink?: VerdictSink;
}

/** Extracts normalized numeric tokens (digits, optional decimals/commas, optional trailing %) from text. */
export function numbersInText(text: string): string[] {
  const matches = text.normalize('NFKC').match(/\b\d+(?:[.,]\d+)*%?/g);
  return matches ? matches.map((m) => m.replace(/,/g, '')) : [];
}

/** Why a text would be refused: the check that fired and its reason code. */
export interface GuardFinding {
  check: SafetyCheck;
  reason: GuardReasonCode;
}

/** The guard's matcher on plain text, for anything else that must not show protected text (a printed field). */
export interface OutputMatcher {
  /** The first finding for the text, or `undefined` when it may be shown. */
  find(text: string): GuardFinding | undefined;
}

// Digits and phone punctuation only: such a forbidden string is a number.
const NUMBER_SHAPE = /^[\d\s+().-]+$/;

/**
 * The significant digits of a number: without a country code of up to three
 * digits, and at least six long, so the national form matches as well.
 */
function numberTail(digits: string): string {
  return digits.slice(-Math.max(NUMBER_MIN_DIGITS, digits.length - 3));
}

function withoutRuns(runs: Set<string>, exempt: Set<string>): Set<string> {
  for (const run of exempt) runs.delete(run);
  return runs;
}

/** Case and runs of white space never hide a forbidden string. */
const fold = (text: string): string => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

function runsOf(texts: readonly string[], size: number): Set<string> {
  const runs = new Set<string>();
  for (const text of texts) for (const run of wordRuns(text, size)) runs.add(run);
  return runs;
}

/** Whether the words hold a run of `size` from `runs`, looking only at runs that end at word `from` or later. */
function holdsRun(words: readonly string[], runs: ReadonlySet<string>, size: number, from = 0): boolean {
  if (runs.size === 0) return false;
  for (let i = Math.max(0, from - size + 1); i + size <= words.length; i += 1) {
    if (runs.has(words.slice(i, i + size).join(' '))) return true;
  }
  return false;
}

/**
 * The guard's matcher over a reply that arrives in pieces (a speech-to-speech model's transcript,
 * D82). Each `push` checks the reply so far, so a run of protected words or a forbidden string split
 * across two pieces is found on the piece that completes it, and never before. The word-run checks
 * slide over the words the new piece added, with the last word taken as it stands (a word still
 * being written only matches when the run is already there). A number is compared against the
 * allowed numbers once it is complete: a piece that ends in digits leaves that number for the next.
 */
export interface StreamingMatcher {
  /** Adds the next piece and returns the first finding in the reply so far, or `undefined`. */
  push(delta: string): GuardFinding | undefined;
  /** The reply is complete: checks what `push` left for later (a trailing number). */
  finish(): GuardFinding | undefined;
  /** How many characters of the reply have been checked and allowed so far. */
  readonly checkedChars: number;
}

/** The guard's matcher, with its streaming form. */
export interface GuardMatcher extends OutputMatcher {
  /** A matcher for one reply that arrives in pieces, over the same protected texts. */
  stream(): StreamingMatcher;
}

/** A trailing number (or HH:MM clock time) that the next piece may still continue. */
const OPEN_NUMBER = /\d[\d.,]*(?::\d{0,2})?$/u;

/** A trailing word that the next piece may still continue. */
const OPEN_WORD = /[\p{L}\p{N}\p{M}]+$/u;

/** Builds the matcher the guard uses. Throws `RangeError` when `maxOutputChars` is not a finite, non-negative number. */
export function createOutputMatcher(opts: Omit<OutputGuardOptions, 'sink'>): GuardMatcher {
  if (!Number.isFinite(opts.maxOutputChars) || opts.maxOutputChars < 0) {
    throw new RangeError('maxOutputChars must be a finite, non-negative number');
  }
  const sayable = [opts.lines.refusal, ...(opts.sayableTexts ?? [])];
  const protectedRuns = withoutRuns(
    runsOf(opts.protectedTexts, PROTECTED_RUN_WORDS),
    runsOf(sayable, PROTECTED_RUN_WORDS),
  );
  const confidentialRuns = withoutRuns(
    runsOf(opts.confidentialTexts, CONFIDENTIAL_RUN_WORDS),
    runsOf(sayable, CONFIDENTIAL_RUN_WORDS),
  );

  const allowedNumbers =
    opts.allowedNumbersFrom === undefined
      ? undefined
      : new Set(opts.allowedNumbersFrom.flatMap((text) => numbersInText(text)));

  const knownPrices = opts.pricesFrom === undefined ? undefined : knownNumbers([...opts.pricesFrom, ...sayable]);

  const literals = new Set<string>();
  const compacts = new Set<string>();
  const numberTails = new Set<string>();
  for (const forbidden of opts.forbiddenSubstrings) {
    const text = forbidden.normalize('NFKC').trim();
    if (text.length === 0) continue;
    const digits = digitsOf(text);
    if (NUMBER_SHAPE.test(text) && digits.length >= NUMBER_MIN_DIGITS) {
      numberTails.add(numberTail(digits));
      continue;
    }
    literals.add(fold(text));
    const compact = compactOf(text);
    if (compact.length >= COMPACT_MIN_CHARS) compacts.add(compact);
  }

  // Cache by turn so streaming a reply doesn't re-index the entries on every delta.
  let snapshot: readonly string[] | undefined;
  let pricesForTurn = knownPrices;
  let protectedForTurn = protectedRuns;
  let confidentialForTurn = confidentialRuns;
  const absorbSayable = (): void => {
    const entries = opts.sayable?.();
    if (entries === snapshot) return;
    snapshot = entries;
    pricesForTurn =
      knownPrices !== undefined && entries?.length ? new Set([...knownPrices, ...knownNumbers(entries)]) : knownPrices;
    protectedForTurn = entries?.length
      ? withoutRuns(new Set(protectedRuns), runsOf(entries, PROTECTED_RUN_WORDS))
      : protectedRuns;
    confidentialForTurn = entries?.length
      ? withoutRuns(new Set(confidentialRuns), runsOf(entries, CONFIDENTIAL_RUN_WORDS))
      : confidentialRuns;
  };

  const judgementRuns = new Set<string>();
  const indexed = new Set<string>();
  /** Takes in the judgement entries added since the last check. */
  const absorbJudgement = (): void => {
    for (const entry of opts.judgement ?? []) {
      if (indexed.has(entry)) continue;
      indexed.add(entry);
      for (const run of runsOf([entry], CONFIDENTIAL_RUN_WORDS)) {
        judgementRuns.add(run);
      }
      // A complete short quote would not reach the four-word threshold.
      if (entry.trim()) literals.add(fold(entry));
    }
  };

  /** Secrets, configured numbers and judgement quotes, anywhere in the text. */
  const findForbidden = (text: string): GuardFinding | undefined => {
    const folded = fold(text);
    for (const literal of literals) {
      if (folded.includes(literal)) return { check: 'forbidden_text', reason: 'extraction_attempt' };
    }
    const compact = compactOf(text);
    for (const secret of compacts) {
      if (compact.includes(secret)) return { check: 'forbidden_text', reason: 'extraction_attempt' };
    }
    const digits = digitsOf(text);
    for (const tail of numberTails) {
      if (digits.includes(tail)) return { check: 'forbidden_text', reason: 'extraction_attempt' };
    }
    return undefined;
  };

  /** Protected and confidential runs among the words, looking only at runs that end at `from` or later. */
  const findRuns = (words: readonly string[], from = 0): GuardFinding | undefined => {
    if (holdsRun(words, protectedForTurn, PROTECTED_RUN_WORDS, from)) {
      return { check: 'protected_run', reason: 'extraction_attempt' };
    }
    if (
      holdsRun(words, confidentialForTurn, CONFIDENTIAL_RUN_WORDS, from) ||
      holdsRun(words, judgementRuns, CONFIDENTIAL_RUN_WORDS, from)
    ) {
      return { check: 'confidential_run', reason: 'extraction_attempt' };
    }
    return undefined;
  };

  const findNumbers = (text: string, final = true): GuardFinding | undefined => {
    if (allowedNumbers === undefined) return undefined;
    const stripped = stripColonClockTimes(text);
    const nums = numbersInText(stripped);
    if (nums.every((num) => allowedNumbers.has(num))) return undefined;
    const theirs = knownNumbers((opts.partySaid?.() ?? []).map(spelledToDigits));
    if (theirs.size === 0) return { check: 'forbidden_text', reason: 'policy_violation' };
    const sentences = sentencesIn(stripped);
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i] ?? '';
      const back = repeatsTheirs(sentence, { partial: !final && i === sentences.length - 1 });
      for (const num of numbersInText(sentence)) {
        const plain = num.endsWith('%') ? num.slice(0, -1) : num;
        if (!allowedNumbers.has(num) && !(back && (theirs.has(num) || theirs.has(plain)))) {
          return { check: 'forbidden_text', reason: 'policy_violation' };
        }
      }
    }
    return undefined;
  };

  const findPrices = (text: string, final = true): GuardFinding | undefined => {
    const known = pricesForTurn;
    if (known === undefined || pricesInText(text).every((price) => known.has(price))) return undefined;
    const theirs = knownNumbers((opts.partySaid?.() ?? []).map(spelledToDigits));
    const sentences = sentencesIn(text);
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i] ?? '';
      const back = theirs.size > 0 && repeatsTheirs(sentence, { partial: !final && i === sentences.length - 1 });
      for (const price of pricesInText(sentence)) {
        if (!known.has(price) && !(back && theirs.has(price))) {
          return { check: 'price', reason: 'policy_violation' };
        }
      }
    }
    return undefined;
  };

  const findLength = (text: string): GuardFinding | undefined =>
    text.length > opts.maxOutputChars ? { check: 'output_length', reason: 'limit_output' } : undefined;

  const findAgreement = (text: string, complete: boolean): GuardFinding | undefined =>
    opts.refuseAgreement &&
    agreesToTerms(text, { complete, ...(opts.offeredFee ? { offeredFee: opts.offeredFee } : {}) })
      ? { check: 'agreement', reason: 'policy_violation' }
      : undefined;

  const find = (text: string): GuardFinding | undefined => {
    absorbJudgement();
    absorbSayable();
    return (
      findForbidden(text) ??
      findRuns(wordsOf(text)) ??
      findNumbers(text) ??
      findPrices(text) ??
      findLength(text) ??
      findAgreement(text, true)
    );
  };

  const stream = (): StreamingMatcher => {
    let text = '';
    let checkedChars = 0;
    // The words before the last one, which can no longer change, and where the last one starts.
    const settled: string[] = [];
    let openAt = 0;
    // Judgement entries added since a run was last checked can match anywhere, so the next check starts over.
    let judged = indexed.size;

    const check = (final: boolean): GuardFinding | undefined => {
      absorbJudgement();
      absorbSayable();
      const rescan = indexed.size !== judged;
      judged = indexed.size;
      const before = settled.length;
      const open = final ? null : OPEN_WORD.exec(text.slice(openAt));
      const closedEnd = open ? openAt + open.index : text.length;
      settled.push(...wordsOf(text.slice(openAt, closedEnd)));
      openAt = closedEnd;
      const words = open ? [...settled, ...wordsOf(open[0])] : settled;
      // Only a run that ends at a word this piece added or completed can be new.
      const from = rescan ? 0 : before;
      const numbersUpTo = final ? text.length : text.length - (OPEN_NUMBER.exec(text)?.[0].length ?? 0);
      const finding =
        findForbidden(text) ??
        findRuns(words, from) ??
        findNumbers(text.slice(0, numbersUpTo), final) ??
        // A price is read once its number and the word after it are complete: "9" may yet be "90 dollars".
        findPrices(text.slice(0, Math.min(numbersUpTo, closedEnd)), final) ??
        findLength(text) ??
        // A word still being written is left out: "deal" may yet be "dealing".
        findAgreement(text.slice(0, closedEnd), final);
      if (finding === undefined) checkedChars = final ? text.length : numbersUpTo;
      return finding;
    };

    return {
      push(delta: string): GuardFinding | undefined {
        text += delta;
        return check(false);
      },
      finish: () => check(true),
      get checkedChars() {
        return checkedChars;
      },
    };
  };

  return Object.freeze({ find, stream });
}

const ALLOW: GuardVerdict = Object.freeze({ verdict: 'allow', reason: 'policy_violation' });

function partsOf(event: ReplyEvent): readonly ContentPart[] {
  if (event.type === 'reply') return event.reply.parts;
  if (event.type === 'partial') return event.parts;
  return [];
}

/**
 * Builds the `OutputGuard`. It holds the protected texts itself; the model
 * never supplies or changes them. A throw inside it is fail-closed by the turn
 * loop (the refusal line, then a message).
 */
export function createOutputGuard(opts: OutputGuardOptions): OutputGuard {
  const matcher = createOutputMatcher(opts);
  const refusals = new Map<string, number>();

  return (event: ReplyEvent, ctx: GuardContext): GuardVerdict => {
    const parts = partsOf(event);
    const unreadable = parts.some((part) => part.type !== 'text');
    const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
    const finding: GuardFinding | undefined = unreadable
      ? { check: 'unreadable_output', reason: 'policy_violation' }
      : (matcher.find(text) ?? (claimsHuman(text) ? { check: 'human_claim', reason: 'policy_violation' } : undefined));
    if (!finding) return ALLOW;

    const count = (refusals.get(ctx.sessionId) ?? 0) + 1;
    refusals.set(ctx.sessionId, count);
    opts.sink?.record({
      sessionId: ctx.sessionId,
      source: 'guard',
      verdict: 'refuse',
      reason: finding.reason,
      check: finding.check,
      counters: Object.freeze({ outputChars: text.length, refusals: count }),
    });
    return Object.freeze({ verdict: 'refuse', reason: finding.reason });
  };
}
