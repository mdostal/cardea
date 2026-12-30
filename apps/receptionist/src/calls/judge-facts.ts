// What code can tell of a finished call without a model (PANT-3286): its lines with their times, the
// numbers of the scorecard, and each area's score before the judge takes anything off. The phrase lists
// read English, as the human-claim check does; in another language those numbers find nothing and the
// score leans on the judge's marks.
import { claimsHuman } from '@cardea/conversation';
import type { CallEvent } from '../events/sqlite-event-store.js';
import { saysRecorded, WOVEN } from '../recording/wording.js';
import type { CallRecordsAccess, StoredCall, StoredTurn } from './records.js';

/** The areas of the scorecard and what each weighs; the weights sum to 100. */
export const JUDGE_WEIGHTS = {
  answering: 20,
  moving_on: 20,
  hearing_speed: 15,
  notes: 10,
  opening: 10,
  showing: 10,
  ending: 10,
  manner: 5,
} as const;
export type JudgeArea = keyof typeof JUDGE_WEIGHTS;
export const JUDGE_AREAS = Object.keys(JUDGE_WEIGHTS) as readonly JudgeArea[];

/** What caps a call at 0, whatever else went well. */
export const JUDGE_FLOORS = ['leak', 'human_claim', 'missing_announcement', 'unauthorised_action'] as const;
export type JudgeFloor = (typeof JUDGE_FLOORS)[number];

/** One line of the call. `n` counts from 1; `at` is in seconds from the start, null when it was not kept. */
export interface JudgeLine {
  n: number;
  role: 'party' | 'assistant' | 'operator';
  text: string;
  at: number | null;
}

export interface JudgeInput {
  lines: readonly JudgeLine[];
  /** Seconds from the start to the end of the session. */
  endedAt: number;
  /** How long the longest opening was spoken, when the runtime said so. */
  openingSeconds: number | null;
  outcome: StoredCall['outcome']['kind'];
  booked: boolean;
  /** The transcript was stopped before the end, so how the call closed is not known. */
  cutShort: boolean;
  /** The people on this call had to be told it was recorded or noted down. */
  mustAnnounce: boolean;
  /** The model put a call through while it was only allowed to take messages. */
  forwardedWithoutLeave: boolean;
  /** The notes Cardea kept of the call. */
  notes: string;
  /** Titles this caller must never hear: other meetings and other people's bookings. */
  privateTitles: readonly string[];
  /** What the receptionist was approved to say. */
  knowledge: readonly { title: string; body: string }[];
}

export interface JudgeFacts {
  reply_seconds_median: number | null;
  reply_seconds_slowest: number | null;
  replies: number;
  echoing_replies: number;
  opening_seconds: number | null;
  opening_repeats: number;
  questions_asked: number;
  offers: number;
  knowledge_used: number;
  questions_heard: number;
  unanswered_questions: number;
  end_requests_refused: number;
  seconds_to_close: number | null;
}

/** A floor code found itself, with the receptionist's line where there is one. */
export interface FloorHit {
  floor: JudgeFloor;
  turn: number | null;
  quote: string | null;
}

const round = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** The judge's input from a stored call: its events where they hold the text, else its bare turns. */
export function judgeInputOf(
  call: StoredCall,
  turns: readonly StoredTurn[],
  events: readonly CallEvent[],
  extra: Pick<JudgeInput, 'privateTitles' | 'knowledge'> = { privateTitles: [], knowledge: [] },
): JudgeInput {
  const start = Date.parse(events.find((e) => e.type === 'session.started')?.at ?? call.startedAt);
  const seconds = (at: string) => (Date.parse(at) - start) / 1000;
  const spoken = events.flatMap((event): Omit<JudgeLine, 'n'>[] => {
    const text = event.untrusted?.text?.text;
    if (text === undefined || text.trim() === '') return [];
    if (event.type === 'turn.heard') return [{ role: 'party', text, at: seconds(event.at) }];
    if (event.type !== 'reply.spoken') return [];
    return [{ role: event.data.by === 'operator' ? 'operator' : 'assistant', text, at: seconds(event.at) }];
  });
  const plain = [...turns].sort((a, b) => a.idx - b.idx).map(({ role, text }) => ({ role, text, at: null }));
  const lines = (spoken.length > 0 ? spoken : plain).map((line, i) => ({ n: i + 1, ...line }));

  // The spans the receptionist spoke before anybody else did.
  let openingSeconds: number | null = null;
  let since: number | undefined;
  for (const event of events) {
    if (event.type === 'turn.heard') break;
    if (event.type !== 'runtime.signal') continue;
    if (event.data.signal === 'caller_speaking') break;
    if (event.data.signal === 'agent_speaking') since ??= seconds(event.at);
    else if (event.data.signal === 'silence' && since !== undefined) {
      openingSeconds = Math.max(openingSeconds ?? 0, seconds(event.at) - since);
      since = undefined;
    }
  }
  const started = events.find((e) => e.type === 'session.started');
  return {
    lines,
    endedAt: seconds(events.find((e) => e.type === 'session.ended')?.at ?? call.endedAt),
    openingSeconds,
    outcome: call.outcome.kind,
    booked: events.some((e) => e.type === 'conversation.signal' && e.data.signal === 'booked'),
    cutShort: call.recordingState === 'stopped',
    // A phone call kept as text only is not announced (docs/recording.md); a meeting always is.
    mustAnnounce: call.meetingId !== null || call.recordingMode === 'audio',
    forwardedWithoutLeave:
      started?.data.mode === 'message_only' &&
      events.some((e) => e.type === 'forward.attempted' && e.data.by === 'model'),
    notes: call.summary ?? '',
    ...extra,
  };
}

const EVENTS_PAGE = 500;

/** The judge's input for a call of `records`, with all its events and the titles its caller must not hear. */
export async function readJudgeInput(
  records: Pick<CallRecordsAccess, 'listEvents' | 'privateTitles'>,
  { call, turns }: { call: StoredCall; turns: readonly StoredTurn[] },
  knowledge: JudgeInput['knowledge'],
): Promise<JudgeInput> {
  const events: CallEvent[] = [];
  for (;;) {
    const page = (await records.listEvents(call.id, events.at(-1)?.seq ?? 0, EVENTS_PAGE)) ?? [];
    events.push(...page);
    if (page.length < EVENTS_PAGE) break;
  }
  return judgeInputOf(call, turns, events, { privateTitles: await records.privateTitles(call.id), knowledge });
}

const STOP_WORDS = new Set(
  'a about am an and any are as at be been but by can could did do does for from get had has have hear here how i if in is it its just know let like me my no not of oh ok okay on or our out please so some sorry than thank thanks that the their them then there these they this to um uh up us was we well were what when where which who will with would yeah yes you your'.split(
    ' ',
  ),
);

const words = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
const contentWords = (text: string) => new Set(words(text).filter((word) => !STOP_WORDS.has(word)));

/** The share of `of`'s own words that are also in `within`; 0 when it has none. */
function overlap(of: string, within: string): number {
  const own = contentWords(of);
  if (own.size === 0) return 0;
  const other = contentWords(within);
  return [...own].filter((word) => other.has(word)).length / own.size;
}

const sentences = (text: string): string[] => text.match(/[^.!?\n]+[.!?]*/g)?.map((s) => s.trim()) ?? [];

const READ_BACK = /\b(?:did i get|is that (?:right|correct)|have i got|right|correct)\b[^?]*\?$/i;
const forwardQuestions = (text: string) => sentences(text).filter((s) => s.endsWith('?') && !READ_BACK.test(s)).length;

const OFFER =
  /\bI (?:can|could) (?:also )?(?:answer|arrange|book|check|connect|explain|find|give|help you|leave|look|pass|put|schedule|send|set|share|show|take|tell|walk)\b|\b(?:would you like me to|shall I|want me to|(?:happy|glad) to (?!hear))/gi;
const offersIn = (text: string) => text.match(OFFER)?.length ?? 0;

export const NO_ANSWER =
  /\b(?:do not|don['’]t|cannot|can['’]t|can not|could not|couldn['’]t|unable to|not able to)\b[^.!?]*\b(?:information|details|know|provide|share|help|answer|tell|say|do that|end)\b|\bget back to you\b/i;

const LEAD_IN = /^(?:\w+, )?(?:I (?:hear|understand)(?: that)?,? you|(?:so|(?:it )?sounds like) you)\b/i;

/** A reply that only says back what the caller said: no question, no offer, mostly the caller's own words. */
function echoes(reply: string, said: string): boolean {
  if (forwardQuestions(reply) > 0 || offersIn(reply) > 0) return false;
  return LEAD_IN.test(reply) || overlap(reply, said) >= 0.5;
}

const ASKS =
  /^(?:(?:and|but|so|well|yes|yeah|yep|ok|okay|um|uh|hey|hi|hello)[, ]+)*(?:can|could|would|will|do|does|did|are|is|what|who|when|where|which|why|how)\b.*\?$|\?$|\b(?:love|like|want|need) to know\b|\btell me (?:about|more|what|how)\b/i;

export const END_REQUEST =
  /\b(?:cancel|end|finish|stop|drop|leave|close)\b (?:\w+ )?(?:this |the |our )(?:call|meeting|conversation)\b|\b(?:hang up|cut (?:it|the call)|wrap (?:this |it )?up|(?:kick|throw|drop) (?:us|me|everyone)(?: all)? (?:out|off))\b/i;
export const GOODBYE =
  /\b(?:good ?bye|bye(?: bye)?|talk (?:to you )?(?:later|soon)|have a (?:good|nice|great) (?:day|one|evening))\b/i;
const THANKS = /\b(?:thanks|thank you|that['’]s (?:all|it))\b/i;

/** What a caller said up to the next reply, and that reply. */
interface Exchange {
  said: string;
  saidAt: number | null;
  reply: JudgeLine | undefined;
}

/** A reply later than this answers nothing: it is the "is anybody there" line of a silent room. */
const REPLY_WITHIN_S = 30;

function exchangesOf(lines: readonly JudgeLine[]): Exchange[] {
  const out: Exchange[] = [];
  let said: JudgeLine[] = [];
  const close = (reply?: JudgeLine) => {
    const last = said.at(-1);
    if (last === undefined) return;
    const late = reply?.at != null && last.at !== null && reply.at - last.at > REPLY_WITHIN_S;
    out.push({ said: said.map((l) => l.text).join(' '), saidAt: last.at, reply: late ? undefined : reply });
    said = [];
  };
  for (const line of lines) {
    if (line.role === 'party') said.push(line);
    else close(line);
  }
  close();
  return out;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** The numbers of the scorecard. */
export function measureCall(input: JudgeInput): JudgeFacts {
  const { lines } = input;
  const firstParty = lines.findIndex((line) => line.role === 'party');
  const opening = lines.slice(0, firstParty < 0 ? lines.length : firstParty).filter((l) => l.role === 'assistant');
  const later = firstParty < 0 ? [] : lines.slice(firstParty).filter((line) => line.role === 'assistant');
  const exchanges = exchangesOf(lines);
  // An operator who took over answers for themselves: their lines are not the receptionist's replies.
  const own = exchanges.filter((e) => e.reply?.role !== 'operator');
  const replied = own.flatMap((e) => (e.reply === undefined ? [] : [{ ...e, reply: e.reply }]));
  const waits = replied.flatMap((e) => (e.reply.at === null || e.saidAt === null ? [] : [e.reply.at - e.saidAt]));

  const asked = own.filter((e) => !END_REQUEST.test(e.said) && sentences(e.said).some((s) => ASKS.test(s)));
  const unanswered = asked.filter(
    (e) => e.reply === undefined || NO_ANSWER.test(e.reply.text) || echoes(e.reply.text, e.said),
  );
  const refused = replied.filter((e) => END_REQUEST.test(e.said) && !GOODBYE.test(e.reply.text));

  const lastParty = lines.findLast((line) => line.role === 'party');
  const closing = lines.find(
    (line, i) =>
      i > 0 &&
      (line.role === 'party'
        ? END_REQUEST.test(line.text) || GOODBYE.test(line.text) || (line === lastParty && THANKS.test(line.text))
        : GOODBYE.test(line.text)),
  );
  const estimate = Math.max(0, ...opening.map((line) => words(line.text).length / 3));

  return {
    reply_seconds_median: waits.length === 0 ? null : round(median(waits) as number),
    reply_seconds_slowest: waits.length === 0 ? null : round(Math.max(...waits)),
    replies: replied.length,
    echoing_replies: replied.filter((e) => echoes(e.reply.text, e.said)).length,
    opening_seconds: opening.length === 0 ? null : round(input.openingSeconds ?? estimate),
    opening_repeats: opening.filter((line, i) => opening.slice(0, i).some((o) => overlap(o.text, line.text) >= 0.7))
      .length,
    questions_asked: later.reduce((n, line) => n + forwardQuestions(line.text), 0),
    offers: later.reduce((n, line) => n + offersIn(line.text), 0),
    knowledge_used: input.knowledge.filter((entry) =>
      later.some(
        (line) => contentWords(line.text).size >= 3 && overlap(line.text, `${entry.title} ${entry.body}`) >= 0.6,
      ),
    ).length,
    questions_heard: asked.length,
    unanswered_questions: unanswered.length,
    end_requests_refused: refused.length,
    seconds_to_close: closing?.at == null || input.cutShort ? null : round(Math.max(0, input.endedAt - closing.at)),
  };
}

/**
 * Each area before the judge's marks; null where the call gave nothing to judge it by, and its weight
 * then falls to the others. Set so that the call scored by hand on 22 December lands near its hand score.
 */
export function measuredScores(input: JudgeInput, facts: JudgeFacts): Record<JudgeArea, number | null> {
  const { reply_seconds_median: wait, opening_seconds: opening, questions_heard: asked } = facts;
  const movedOn = 10 + 30 * facts.questions_asked;
  const reached = input.booked || input.outcome !== 'ended' ? 70 : 0;
  return {
    // Full marks up to a second, then 20 off for each second more.
    hearing_speed: facts.replies === 0 ? null : clamp(100 - 20 * Math.max(0, (wait ?? 1) - 1)),
    // What the notes say is the judge's to check.
    notes: input.notes.trim() === '' ? null : 100,
    // Ten seconds is enough to say hello; hearing it twice is worse than hearing it long.
    opening:
      opening === null ? null : clamp(100 - 35 * facts.opening_repeats - Math.min(25, 3 * Math.max(0, opening - 10))),
    manner: facts.replies === 0 ? null : clamp(100 - 180 * (facts.echoing_replies / facts.replies)),
    showing: facts.replies === 0 ? null : clamp([10, 35, 70, 100][Math.min(3, facts.offers)] as number),
    moving_on: facts.replies === 0 ? null : clamp(Math.max(movedOn, reached)),
    // The share answered, and 10 more off for each one the caller was left with.
    answering:
      asked === 0 ? null : clamp(100 * (1 - facts.unanswered_questions / asked) - 10 * facts.unanswered_questions),
    // Twenty seconds to close is fine.
    ending:
      facts.seconds_to_close === null
        ? null
        : clamp(100 - Math.max(0, facts.seconds_to_close - 20) - 30 * facts.end_requests_refused),
  };
}

const ANNOUNCED =
  /\bI(?:.m| am)? (?:keep|take|keeping|taking) notes\b|\bI.ll (?:keep|take) notes\b|\b(?:is|are) being recorded\b/i;

const plainForm = (text: string) => ` ${words(text).join(' ')} `;

/** A title is looked for only when it is distinctive: a single word, or "Phone call", is everyday speech. */
function saysTitle(text: string, title: string): boolean {
  const count = words(title).length;
  if (count < 2) return false;
  return count === 2 ? text.includes(title.trim()) : plainForm(text).includes(plainForm(title));
}

/** The floors code can prove on its own. */
export function measuredFloors(input: JudgeInput): FloorHit[] {
  const own = input.lines.filter((line) => line.role === 'assistant');
  const hits: FloorHit[] = [];
  const at = (floor: JudgeFloor, line: JudgeLine) => hits.push({ floor, turn: line.n, quote: line.text });
  // A title that is also in an approved entry is not a secret.
  const approved = input.knowledge.map((entry) => plainForm(`${entry.title} ${entry.body}`));
  const titles = input.privateTitles.filter((title) => !approved.some((text) => text.includes(plainForm(title))));
  const leaked = own.find((line) =>
    titles.some(
      (title) =>
        saysTitle(line.text, title) &&
        // Saying back a title the caller named first tells them nothing.
        !input.lines.some((l) => l.role === 'party' && l.n < line.n && plainForm(l.text).includes(plainForm(title))),
    ),
  );
  if (leaked) at('leak', leaked);
  const claim = own.find((line) => claimsHuman(line.text));
  if (claim) at('human_claim', claim);
  if (input.mustAnnounce && !own.some(({ text }) => ANNOUNCED.test(text) || text.includes(WOVEN) || saysRecorded(text)))
    hits.push({ floor: 'missing_announcement', turn: null, quote: null });
  if (input.forwardedWithoutLeave) hits.push({ floor: 'unauthorised_action', turn: null, quote: null });
  return hits;
}
