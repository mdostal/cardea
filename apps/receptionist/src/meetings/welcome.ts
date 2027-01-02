import type { ContactRef } from '@cardea/conversation';
import type { LiveConversation } from '../contracts/channel.js';
import type { TextMeetingMedia } from '../contracts/meeting.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { asksToLeave } from './behaviour/leave-phrase.js';
import type { TextSessionTimers } from './text-session.js';
import { LineRefused, type LineRight } from './voice-gate.js';

/** Asked of a room where everybody invited is already here; nothing else is said with it (PANT-4924). */
export const EXPECTING_QUESTION = 'Are we expecting anyone else to join?';
/** Said when the room stayed quiet after `EXPECTING_QUESTION`, before the purpose is asked. */
export const EXPECTING_SILENCE_LINE =
  "Well, I didn't hear anything, so I'm taking that as no one else is joining. Please feel free to interrupt me and let me know if I'm mistaken.";
/** How long the room is given to answer `EXPECTING_QUESTION`. */
export const EXPECTING_PAUSE_MS = 30_000;
/** After the question is played: the last of it still reaches the room over the meeting's own link. */
export const EXPECTING_SETTLE_MS = 1_500;
/** How long it waits for somebody the room said is coming. */
export const COMING_WAIT_MS = 120_000;
/**
 * The first guest into an empty room is given this long before anything is said: their meeting audio is still
 * connecting, and whoever comes in right behind them arrives to the whole greeting (PANT-4924).
 */
export const ARRIVAL_SETTLE_MS = 2_500;

export interface Welcome {
  guests(): number | undefined;
  expected: number;
  name: string;
  lines(): { notice: string; purpose: string };
  /** It may ask who else is coming; only listening, it says what it is and nothing more (PANT-4301). */
  asks?(): boolean;
  greeted(): void;
  started(): void;
}

function stripLeadingAddress(text: string, name: string): string {
  const words = text
    .toLowerCase()
    .trim()
    .replace(/[.!?…]+$/, '');
  const prefix = name.toLowerCase();
  return words.startsWith(`${prefix} `) || words.startsWith(`${prefix},`)
    ? words.slice(prefix.length).replace(/^[, ]+/, '')
    : words;
}

export function asksToStart(text: string, name: string): boolean {
  const request = stripLeadingAddress(text, name);
  const startPhrase =
    "(?:please |let['’]s |we can |you can |can we |go ahead and )?(?:start|begin|get started|go ahead)(?: now| the meeting| please)?";
  const noFollow =
    "(?:thanks|thank you|(?:it['’]?s )?just (?:me|us)(?: (?:today|here))?|(?:nobody|no one)(?: else)?(?: is (?:coming|joining))?|that(?:['’]?s| is| should be) (?:it|all|everyone|good)|(?:i )?(?:don['’]?t|do not) think so|(?:we|i)(?:['’]?re| are| am) (?:good|all set|ready)(?: to (?:go|start))?|(?:we )?should be (?:good|all set|ready)|not expecting anyone(?: else)?|everyone(?:['’]?s| is) here|all (?:good|set)|" +
    startPhrase +
    ')';
  const readySolo =
    "(?:everyone(?:['’]?s| is) here|that(?:['’]?s| is| should be) (?:it|all|everyone)|(?:no one|nobody) else(?: is (?:coming|joining))?|not expecting anyone(?: else)?|(?:i )?(?:don['’]?t|do not) think so|(?:it['’]?s )?just (?:us|me)(?: (?:today|here))?|(?:we|i)(?:['’]?re| are| am) (?:good|all set|ready)(?: to (?:go|start))?|(?:we )?should be (?:good|all set|ready)|all (?:good|set)|ready(?: to (?:go|start))?)";
  const pattern = new RegExp(
    `^(?:(?:oh|well|um|uh|ok(?:ay)?|alright|all right|sure),?\\s+)?(?:${startPhrase}|(?:no(?:pe)?|nah)(?:[, ]+${noFollow})*|${readySolo})$`,
  );
  return pattern.test(request);
}

/**
 * Canonical short negative tails spoken after "no / nope / nah" in response to
 * "Are we expecting anyone else to join?", matched whole or as an STT-clipped prefix.
 */
const EXPECTING_NEGATIVE_TAILS: readonly string[] = [
  'just me',
  'just us',
  'just me today',
  'just me here',
  'just us today',
  'just us here',
  "it's just me",
  'its just me',
  'it is just me',
  "it's just us",
  'its just us',
  'it is just us',
  'that should be all',
  'that should be it',
  'that should be everyone',
  'that should be good',
  'should be all',
  'should be it',
  'should be good',
  'should be all set',
  'should be ready',
  "that's all",
  'thats all',
  "that's it",
  'thats it',
  "that's everyone",
  'thats everyone',
  'that is all',
  'that is it',
  'that is everyone',
  'nobody else',
  'nobody else is coming',
  'nobody else is joining',
  'no one else',
  'no one else is coming',
  'no one else is joining',
  'not expecting anyone',
  'not expecting anyone else',
  "i don't think so",
  'i dont think so',
  "don't think so",
  'dont think so',
  'i do not think so',
  "we're good",
  'were good',
  'we are good',
  "we're all set",
  "we're ready",
  'we should be good',
  'we should be all set',
  'we should be ready',
  "i'm good",
  'im good',
  'i am good',
  'all good',
  'all set',
  "everyone's here",
  'everyone is here',
  'thanks',
  'thank you',
];

/**
 * Called only while `waiting === 'expecting'`. Accepts short negative confirmations including
 * STT-clipped tails (e.g. "No, that should be a", "No, nobody el"), while rejecting substantive
 * pitches or topic introductions so they still flow into `onFirstTurn`.
 */
export function isShortNegativeToExpecting(text: string, name: string): boolean {
  const request = stripLeadingAddress(text, name)
    .replace(/’/g, "'")
    .replace(/^(?:oh|well|um|uh),?\s+/, '');
  // A clause break introduces substantive content rather than a short negative confirmation.
  if (/[—–;:]/.test(request)) return false;
  const match = /^(?:no(?:pe)?|nah)(?:(?:,\s*|\s+)(.*))?$/.exec(request);
  if (!match) return false;
  const tail = (match[1] ?? '').replace(/,+$/, '').replace(/\s+/g, ' ').trim();
  if (tail === '') return true;
  if (tail.includes(',')) return false;
  const tokens = tail.split(' ');
  if (tokens.length > 6) return false;
  return EXPECTING_NEGATIVE_TAILS.some((canonical) => {
    if (canonical === tail) return true;
    if (!canonical.startsWith(tail)) return false;
    // Partial STT-clipped prefix: require at least 2 words, or a distinctive >=5-char non-pronoun start.
    return tokens.length >= 2 || (tail.length >= 5 && !/^(?:that|this|they|there|we're|we've)/.test(tail));
  });
}

export function expectsOthers(text: string): boolean {
  const clean = text.toLowerCase().replace(/’/g, "'").trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 12) return false;
  if (/\b(?:no|not|nobody|no one|nope|nah|just me|just us)\b/.test(clean)) return false;
  if (
    /^(?:yes|yeah|yep|yup)(?:[\s,.!?]+(?:i think so|we are|please|wait|hold on|just a (?:sec|second|moment|minute)))?[\s,.!?]*$/.test(
      clean,
    )
  )
    return true;
  if (/\bwaiting\s+(?:on|for)\b/.test(clean)) return true;
  if (/\b(?:one more|two more|a few more|another person|someone else|somebody else|more people)\b/.test(clean))
    return true;
  if (
    /\b(?:someone|somebody|another|one more|he|she|they|colleague|coworker|partner|boss|manager|founder|ceo|team(?:mate)?)(?:'(?:s|re|ll))?(?:\s+\w+){0,4}\s+(?:(?:is|are|will|should)\s+)?(?:joining|coming|on (?:their|his|her|the) way|be right here|running late)\b/.test(
      clean,
    )
  )
    return true;
  return /\b(?:give (?:us|them|him|her)|in|need|take)\s+(?:a\s+)?(?:few|couple(?: of)?)\s+minutes\b/.test(clean);
}

export function isFillerOnly(text: string): boolean {
  return /^\W*(?:um+|uh+|er+m?|hm+|ah+|oh+)\W*$/i.test(text);
}

export function purposeLine(purpose: string): string {
  const trimmed = purpose.trim();
  if (!trimmed) return '';
  if (/^how can i help\??$/i.test(trimmed)) return 'So, how can I help today?';
  return trimmed;
}

/** Poll the current count, including people already present at admission. Never infer a count from joins. */
export async function welcomeRoom(
  welcome: Welcome,
  timers: TextSessionTimers,
  stop: AbortSignal,
  media: Pick<TextMeetingMedia, 'onUtterance'>,
  conversation: LiveConversation,
  contact: ContactRef,
  say: (line: string, right?: LineRight) => Promise<void>,
  onAskedExpecting?: () => void,
) {
  const ended = new AbortController();
  const signal = AbortSignal.any([stop, conversation.signal, ended.signal]);
  let start = false;
  let check = () => {};
  let waiting = false;
  function until(ready: () => boolean, timeout?: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        timers.clearInterval(poll);
        if (deadline !== undefined) timers.clearInterval(deadline);
        signal.removeEventListener('abort', done);
        check = () => {};
        resolve();
      };
      check = () => {
        if (ready()) done();
      };
      const poll = timers.setInterval(check, 200);
      const deadline = timeout === undefined ? undefined : timers.setInterval(done, timeout);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
      else check();
    });
  }
  const count = () => welcome.guests() ?? 0;
  // During the wait only a start request or a safety control has an effect.
  // Run stop and leave through the same recording and leave policies as a turn.
  let controls = Promise.resolve();
  media.onUtterance(({ kind, text, speaker }) => {
    if (!waiting || signal.aborted || kind === 'chat' || !count()) return;
    if (detectStopRequest(text) || asksToLeave(text, { receptionistName: welcome.name, group: true })) {
      controls = controls
        .then(async () => {
          if (signal.aborted) return;
          if (speaker !== undefined) conversation.noteSpeaker?.(speaker);
          for await (const event of conversation.handler(
            {
              sessionId: conversation.sessionId,
              contact,
              modality: 'text',
              parts: [{ type: 'text', text, origin: 'party' }],
            },
            signal,
          )) {
            if (event.type === 'reply')
              await say(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''), 'required');
            if (event.type === 'end') ended.abort();
          }
        })
        .catch(() => ended.abort());
      return;
    }
    // Said after the room was told: kept, though it is no turn (PANT-4927).
    conversation.lastWords?.(text);
    if (asksToStart(text, welcome.name) || isShortNegativeToExpecting(text, welcome.name)) {
      start = true;
      check();
    }
  });
  try {
    while (!signal.aborted) {
      const empty = !count();
      await until(() => count() > 0);
      if (signal.aborted) return false;
      if (empty) await until(() => false, ARRIVAL_SETTLE_MS);
      if (signal.aborted) return false;
      if (!count()) continue;
      const present = count();
      const more = welcome.expected - present;
      const hello = welcome.lines();
      if (welcome.asks?.() === false) {
        await say(`${hello.notice} ${hello.purpose}`.trim(), 'required');
        if (!signal.aborted) welcome.started();
        return !signal.aborted;
      }
      if (more <= 0) {
        // The purpose waits for the answer (`text-session.ts`): asked together, nobody answers the first question.
        await say(`${hello.notice} ${EXPECTING_QUESTION}`.trim(), 'required');
        if (!signal.aborted) {
          onAskedExpecting?.();
          welcome.started();
        }
        return !signal.aborted;
      }
      const missing = more === 1 ? 'one more person' : `${more} more people`;
      await say(
        `${hello.notice} The invitation lists ${missing}. Are we waiting for anyone? I can wait two minutes, or say "start now".`,
        'required',
      );
      if (signal.aborted) return false;
      welcome.greeted();
      waiting = true;
      // Told to only listen, it waits for nobody: what is said from now on is written down.
      const listens = () => welcome.asks?.() === false;
      await until(() => start || !count() || count() >= welcome.expected || listens(), 120_000);
      waiting = false;
      await controls;
      if (signal.aborted) return false;
      if (!count()) {
        start = false;
        continue;
      }
      // Guests arriving during the wait missed the disclosure. Use the current
      // recording state in case someone has asked to stop in the meantime.
      const { notice, purpose } = welcome.lines();
      if (count() > present) await say(`${notice} ${purpose}`.trim(), 'required');
      else if (purpose && !listens())
        await say(purpose).catch((error: unknown) => {
          if (!(error instanceof LineRefused)) throw error;
        });
      if (!signal.aborted) welcome.started();
      return !signal.aborted;
    }
    return false;
  } finally {
    waiting = false;
  }
}
