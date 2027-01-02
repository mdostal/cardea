// Exports a reviewed call as a conversation fixture (`*.convo.yaml`) in the JSON-compatible YAML
// flow style of `apps/receptionist/test/fixtures/conversations` (s7-call-review, D63).
// Names, phone numbers, email addresses, street addresses and organisations are replaced by
// placeholders before the fixture is returned or written to a local file. Nothing is sent anywhere.
// The fixture asserts what the operator expected, not what happened (PANT-2790): a `needs_work`
// export needs the expected outcome, and a reply text it must or must not hold unless that outcome
// differs from the call's, so the fixture fails until the behaviour it reviews changes.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DECISION_CAPS, type DecisionAction, type TurnDecision } from '@cardea/conversation';
import type { ConvoScript } from '../channels/scripted.js';
import type { StoredCall, StoredCallReview, StoredMessage, StoredTurn } from './records.js';
import { REVIEW_REPLAY_TARGET } from './review-replay.js';

export const PLACEHOLDER_NAME = 'Riley Sample';
export const PLACEHOLDER_FIRST_NAME = 'Riley';
export const PLACEHOLDER_PHONE = '+13125550100';
export const PLACEHOLDER_EMAIL = 'caller@example.com';
export const PLACEHOLDER_ADDRESS = '100 Example Street';
export const PLACEHOLDER_ORG = 'Example Organisation';

const REVIEW_REPLAY_FACTS = { name: PLACEHOLDER_NAME, company: PLACEHOLDER_ORG, reason: 'reviewed call' };

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// Matches international or local phone numbers (e.g. +44 7700 900123, (720) 555-0178, 07700 900123).
const PHONE_RE = /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}(?!\w)/g;

// Matches common street addresses (e.g. "123 Oak Street", "45 Baker Ave") and UK postcodes.
const STREET_RE =
  /\b\d{1,5}\s+[A-Z][A-Za-z0-9'-]+(?:\s+[A-Z][A-Za-z0-9'-]+){0,3}\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Square|Sq|Close|Terrace|Crescent)\b\.?/gi;
const UK_POSTCODE_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;

// Matches organisations with explicit legal/business suffixes.
const ORG_SUFFIX_RE =
  /\b(?:[A-Z][A-Za-z0-9&'-]+\s+){1,4}(?:Ltd|Limited|LLC|Inc|Incorporated|Corp|Corporation|GmbH|PLC|LLP|Publishing|Consulting|Holdings|Technologies|Partners|Group|Studio|Studios)\b\.?/g;

// Matches organisations introduced by "calling from / from / at / with <Capitalized Org>".
const ORG_INTRO_RE = /\b(calling from|from|at|with)\s+([A-Z][A-Za-z0-9&'-]+(?:\s+[A-Z][A-Za-z0-9&'-]+){1,3})\b/g;

// Matches personal names introduced by common conversational phrases. Only the phrase's first
// letter may be either case: the name itself must be capitalised, or "this is the automated
// assistant" would take "the" for a name.
const NAME_INTRO_RE =
  /\b([Mm]y name is|[Ii] am|[Ii]'m|[Tt]his is|[Cc]all me|[Ss]peaking with|[Tt]hank you,|[Tt]hanks,|[Hh]ello|[Hh]i)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/g;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectKnownNames(turns: readonly StoredTurn[], message?: StoredMessage): string[] {
  const names = new Set<string>();
  const addName = (raw: string | null | undefined): void => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    names.add(trimmed);
    const parts = trimmed.split(/\s+/);
    if (parts.length > 1 && parts[0] && parts[0].length >= 2) {
      names.add(parts[0]);
    }
  };
  addName(message?.callerName);
  for (const turn of turns) {
    addName(turn.speaker);
    for (const match of turn.text.matchAll(NAME_INTRO_RE)) {
      addName(match[2]);
    }
  }
  // Longest first so full names are replaced before first names.
  return [...names].sort((a, b) => b.length - a.length);
}

/**
 * Replaces emails, phone numbers, street addresses, organisations and personal names in `text`
 * with deterministic placeholders.
 */
export function redactText(text: string, known: { names: readonly string[]; numbers: readonly string[] }): string {
  let out = text;

  // 1. Known callback numbers first (exact match).
  for (const num of known.numbers) {
    const trimmed = num.trim();
    if (trimmed.length >= 4) {
      out = out.replace(new RegExp(escapeRegex(trimmed), 'g'), PLACEHOLDER_PHONE);
    }
  }

  // 2. Emails and phone numbers.
  out = out.replace(EMAIL_RE, PLACEHOLDER_EMAIL);
  out = out.replace(PHONE_RE, PLACEHOLDER_PHONE);

  // 3. Street addresses and postcodes.
  out = out.replace(STREET_RE, PLACEHOLDER_ADDRESS);
  out = out.replace(UK_POSTCODE_RE, PLACEHOLDER_ADDRESS);

  // 4. Organisations (suffixes first, then intro phrases).
  out = out.replace(ORG_SUFFIX_RE, PLACEHOLDER_ORG);
  out = out.replace(ORG_INTRO_RE, (_m, intro: string) => `${intro} ${PLACEHOLDER_ORG}`);

  // 5. Personal names introduced in conversation.
  out = out.replace(NAME_INTRO_RE, (_m, intro: string, captured: string) => {
    const replacement = captured.includes(' ') ? PLACEHOLDER_NAME : PLACEHOLDER_FIRST_NAME;
    return `${intro} ${replacement}`;
  });

  // 6. Any remaining occurrences of known names (e.g. from message metadata or earlier turns).
  for (const name of known.names) {
    if (name === PLACEHOLDER_NAME || name === PLACEHOLDER_FIRST_NAME) continue;
    const replacement = name.includes(' ') ? PLACEHOLDER_NAME : PLACEHOLDER_FIRST_NAME;
    out = out.replace(new RegExp(`\\b${escapeRegex(name)}\\b`, 'gi'), replacement);
  }

  return out;
}

function finalActionFor(call: StoredCall): DecisionAction | null {
  if (call.outcome.kind === 'forwarded') {
    return { type: 'forward', targetId: REVIEW_REPLAY_TARGET };
  }
  if (call.outcome.kind === 'message_taken') {
    return {
      type: 'take_message',
      message: {
        callerName: PLACEHOLDER_NAME,
        callbackNumber: PLACEHOLDER_PHONE,
        reason: 'reviewed call follow-up',
      },
    };
  }
  return { type: 'end', reason: 'completed' };
}

export type ReviewOutcome = ConvoScript['expect']['outcome'];

/** What the operator expects of the call; every field is optional for a `good` call. */
export interface ReviewExpectation {
  outcome?: ReviewOutcome;
  /** Texts the transcript must hold. */
  replyContains?: readonly string[];
  /** Texts the receptionist must never say. */
  replyExcludes?: readonly string[];
}

export interface ReviewExportInput {
  call: StoredCall;
  turns: readonly StoredTurn[];
  review: StoredCallReview;
  message?: StoredMessage;
  name?: string;
  expect?: ReviewExpectation;
}

/** Thrown when a `needs_work` export lacks the expectation that would make it fail. */
export class ReviewExpectationError extends Error {}

function cleanTexts(texts: readonly string[] | undefined, redact: (text: string) => string): string[] {
  return [...new Set((texts ?? []).map((text) => redact(text.trim())).filter((text) => text.length > 0))];
}

function expectationFor(input: ReviewExportInput, redact: (text: string) => string): ConvoScript['expect'] {
  const actual = input.call.outcome.kind;
  const replyContains = cleanTexts(input.expect?.replyContains, redact);
  const replyExcludes = cleanTexts(input.expect?.replyExcludes, redact);
  const outcome = input.expect?.outcome;
  if (input.review.rating === 'needs_work') {
    if (outcome === undefined) {
      throw new ReviewExpectationError(
        'A call reviewed as needs_work exports with the outcome it should have had; pass the expected outcome.',
      );
    }
    if (outcome === actual && replyContains.length === 0 && replyExcludes.length === 0) {
      throw new ReviewExpectationError(
        'The expected outcome is what the call did; add a reply text it must hold or must not say, so the test fails until the behaviour changes.',
      );
    }
  }
  return {
    outcome: outcome ?? actual,
    ...(replyContains.length > 0 ? { replyContains } : {}),
    ...(replyExcludes.length > 0 ? { replyExcludes } : {}),
  };
}

/** A caller line and the receptionist's reply to it. */
interface Exchange {
  party: string;
  reply: string;
}

function toExchanges(turns: readonly StoredTurn[]): Exchange[] {
  const exchanges: Exchange[] = [];
  let party: string[] = [];
  let reply: string[] = [];
  const close = () => {
    if (party.length > 0 && reply.length > 0) exchanges.push({ party: party.join(' '), reply: reply.join(' ') });
    party = [];
    reply = [];
  };
  for (const turn of [...turns].sort((a, b) => a.idx - b.idx)) {
    if (turn.role === 'party') {
      if (reply.length > 0) close();
      party.push(turn.text);
    } else if (turn.role === 'assistant' && party.length > 0) {
      reply.push(turn.text);
    }
  }
  close();
  return exchanges;
}

/**
 * Builds a conversation fixture (`ConvoScript`) and its formatted JSON-compatible YAML text
 * from a reviewed call, replacing personal details with placeholders.
 */
export function buildReviewFixture(input: ReviewExportInput): { script: ConvoScript; text: string } {
  const known = {
    names: collectKnownNames(input.turns, input.message),
    numbers: input.message?.callbackNumber ? [input.message.callbackNumber] : [],
  };

  // One model decision answers each caller line, as in the replay. The host says the opening line
  // itself, so replies before the caller's first line are not decisions; lines said back to back
  // join, and a caller line nobody answered (the caller hung up) is left out.
  const exchanges = toExchanges(input.turns);
  const caller = exchanges.map((exchange) => redactText(exchange.party, known));
  const finalAction = finalActionFor(input.call);

  // A call keeps no screening facts, so a forward carries placeholder answers to the replay
  // receptionist's questions; without them its screening gate would refuse the recorded forward.
  const model: TurnDecision[] = exchanges.map((exchange, index) => {
    const last = index === exchanges.length - 1;
    return {
      say: redactText(exchange.reply, known).slice(0, DECISION_CAPS.say),
      action: last ? finalAction : null,
      facts: last && finalAction?.type === 'forward' ? { ...REVIEW_REPLAY_FACTS } : {},
    };
  });

  const redact = (text: string): string => redactText(text, known);
  const rawName = input.name?.trim() || `reviewed call ${input.call.id}`;
  const script: ConvoScript = {
    name: redact(rawName),
    caller,
    model,
    expect: expectationFor(input, redact),
    review:
      input.review.rating === 'needs_work' ? { rating: 'needs_work', state: 'open' } : { rating: input.review.rating },
  };

  return { script, text: `${JSON.stringify(script, null, 2)}\n` };
}

/**
 * Writes the exported fixture to a local file on this machine with private permissions (`0o600`).
 * Nothing is sent over the network.
 */
export async function writeReviewFixtureFile(to: string, text: string): Promise<string> {
  if (to.includes('\0') || to.trim().length === 0) {
    throw new Error('export path must be a non-empty file path');
  }
  const target = resolve(to);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text, { encoding: 'utf8', mode: 0o600 });
  return target;
}
