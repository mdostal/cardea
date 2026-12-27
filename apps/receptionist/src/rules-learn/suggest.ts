// Learn from my calls (PANT-3530, "Your rules"): the operator's own notes, files and call records are read on this
// install for sentences that state a rule, such as "always put +15550100199 through", "a server outage is urgent" or
// "send me a daily list". Each suggestion is the setting it would change and the sentence it came from, copied as it
// stands in the source. No model reads the text and nothing leaves the install: the match is fixed patterns in code.
// Nothing is applied here; the operator says yes to each one, through `settings.set` or `settings.rules.set`.
//
// The text is outside text: it is matched, never followed, and every value taken from it is checked against the
// setting's own rules before it is offered.
import { callerKey, URGENT_SIGN_MAX_CHARS } from '../settings/house-rules.js';

/** Where a suggestion would go: a `settings.set` key, or the never-say list of `settings.rules.set`. */
export type LearnedVia = 'settings.set' | 'settings.rules.set';

export interface LearnedRule {
  /** The setting key (`house_rules.always_through.add`), or `answers.never_say` for the never-say list. */
  key: string;
  value: string;
  via: LearnedVia;
  /** The sentence the rule came from, exactly as it stands in the source. */
  sentence: string;
  /** Which source it was in: `file`, or `call <id>` / `circleback <id>`. */
  source: string;
}

export interface LearnSource {
  source: string;
  text: string;
}

/** At most this many suggestions come back, the first found first. */
export const LEARNED_MAX = 50;
/** A sentence longer than this is not offered: it is a paragraph, not a rule. */
const SENTENCE_MAX = 400;
const PHRASE_MAX_WORDS = 10;

/** The sentences of a text, each exactly as it stands in it. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/(?:[^.!?\n]|[.!?](?=[^\s.!?]))+[.!?]*/g)) {
    const sentence = match[0].trim();
    if (sentence.length >= 8 && sentence.length <= SENTENCE_MAX) out.push(sentence);
  }
  return out;
}

const PHONE = /\+[1-9][\d\s().-]{6,20}\d/g;
const MAIL = /[^\s@<>()",;:]{1,64}@[^\s@<>()",;:]{1,190}\.[A-Za-z]{2,63}/g;

/** The phone numbers and email addresses named in a sentence, in the form the caller lists keep. */
const callersIn = (sentence: string): string[] =>
  [...(sentence.match(PHONE) ?? []), ...(sentence.match(MAIL) ?? [])]
    .map((found) => callerKey(found))
    .filter((found): found is string => found !== undefined);

/** A short phrase: trimmed of quotes, closing punctuation and leading articles; undefined when too long or empty. */
function phrase(raw: string | undefined): string | undefined {
  const words = (raw ?? '')
    .replace(/["“”'‘’]/g, '')
    .replace(/[.!?,;:]+$/, '')
    .trim()
    .replace(/^(?:that|the|a|an|any|anything about)\s+/i, '');
  if (words === '' || words.length > URGENT_SIGN_MAX_CHARS) return undefined;
  if (words.split(/\s+/).length > PHRASE_MAX_WORDS) return undefined;
  return /^[^\p{Cc}]+$/u.test(words) ? words : undefined;
}

const hhmm = (hour: string, minute = '00', half?: string): string | undefined => {
  let h = Number(hour);
  if (half !== undefined) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (/^p/i.test(half) ? 12 : 0);
  }
  if (h > 23 || Number(minute) > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${minute.padStart(2, '0')}`;
};

/** `08:00-20:00` from "between 8am and 8pm" or "08:00-20:00" in the sentence. */
function hoursIn(sentence: string): string | undefined {
  const time = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?`;
  const found = new RegExp(`${time}\\s*(?:-|–|to|until|and)\\s*${time}`, 'i').exec(sentence);
  if (found === null) return undefined;
  const [, h1, m1, half1, h2, m2, half2] = found;
  if (half1 === undefined && half2 === undefined && m1 === undefined && m2 === undefined) return undefined;
  const from = hhmm(h1 ?? '', m1, half1 ?? (half2 && Number(h1) < Number(h2) ? half2 : half1));
  const to = hhmm(h2 ?? '', m2, half2);
  return from && to ? `${from}-${to}` : undefined;
}

/** "10%", "10 percent", "10-15%". */
function percentIn(text: string): string | undefined {
  const found = /(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?\s*(?:%|per\s?cent)/i.exec(text);
  if (found === null) return undefined;
  return found[2] === undefined ? found[1] : `${found[1]}-${found[2]}`;
}

type Found = Omit<LearnedRule, 'sentence' | 'source'>;
const set = (key: string, value: string): Found => ({ key, value, via: 'settings.set' });

/** The rules one sentence states. */
export function rulesIn(sentence: string): Found[] {
  const out: Found[] = [];
  const s = sentence.toLowerCase();
  const through = /\b(?:put|let|send|patch|forward|get|gets|comes?)\b[^!?\n]{0,60}\bthrough\b/.test(s);
  const callers = callersIn(sentence);
  if (callers.length > 0 && through && /\b(?:always|straight|right away|immediately)\b/.test(s)) {
    for (const caller of callers) out.push(set('house_rules.always_through.add', caller));
  } else if (callers.length > 0 && ((through && /\b(?:never|don't|do not|no)\b/.test(s)) || /\bblock\b/.test(s))) {
    for (const caller of callers) out.push(set('house_rules.never_through.add', caller));
  }

  const urgent =
    /^(?:if\s+)?(.+?)\s+(?:is|are|counts as|means(?: it is| it's)?)\s+(?:always\s+)?(?:urgent|an emergency)\b/i.exec(
      sentence,
    );
  const sign = phrase(urgent?.[1]);
  if (sign !== undefined && !/^(?:it|this|that|what|nothing|everything)$/i.test(sign))
    out.push(set('house_rules.urgent_signs.add', sign));
  if (/\burgent\b/.test(s)) {
    const hours = hoursIn(sentence);
    if (hours !== undefined) out.push(set('house_rules.urgent_hours', hours));
  }

  const never =
    /\b(?:never|don't|do not|must not|mustn't)\s+(?:ever\s+)?(?:say|mention|promise|tell (?:them|callers|anyone))\s+(.+)$/i.exec(
      sentence,
    );
  const words = phrase(never?.[1]);
  if (words !== undefined) out.push({ key: 'answers.never_say', value: words, via: 'settings.rules.set' });

  if (/\b(?:never|don't|do not|no)\b[\w\s]{0,30}\b(?:quote|give|name|make up|invent)\b[\w\s]{0,20}\bprices?\b/.test(s))
    out.push(set('house_rules.prices_from_knowledge', 'true'));
  if (/\bone[-\s]?pager\b|\bone[-\s]page (?:summary|overview)\b/.test(s) && /\b(?:ask|send|want|get)\b/.test(s))
    out.push(set('house_rules.ask_one_pager', 'true'));

  const percent = percentIn(sentence);
  if (percent !== undefined && /\b(?:referral|refer|partner|commission|bring)\w*\b/.test(s)) {
    if (/\bwe pay\b|\bwe give\b|\bwe'll pay\b/.test(s)) out.push(set('persona.referral.we_pay', percent));
    else if (/\bthey pay\b|\bwe (?:get|take|ask for)\b/.test(s)) out.push(set('persona.referral.they_pay', percent));
  }
  if (/\b(?:which way|what direction|bring(?:ing)? (?:us )?work|want work from us)\b/.test(s) && /\bask\b/.test(s))
    out.push(set('house_rules.partner_direction', 'true'));

  const score =
    /\b(?:score|rated|rating)\s+(?:of\s+|is\s+)?(?:above|over|at least|more than|higher than)\s+(\d{1,3})\b/.exec(s);
  if (
    score !== undefined &&
    score !== null &&
    Number(score[1]) <= 100 &&
    /\b(?:tell|send|notify|ping|reach|only)\b/.test(s)
  ) {
    out.push(set('house_rules.delivery', 'above_score'));
    out.push(set('house_rules.delivery_score', score[1] ?? ''));
  } else if (
    /\b(?:daily|once a day|every (?:morning|evening|day))\b/.test(s) &&
    /\b(?:list|digest|summary|roundup|email|send|tell)\b/.test(s)
  )
    out.push(set('house_rules.delivery', 'daily'));
  else if (
    /\b(?:tell|send|notify|ping|text|let)\b[\w\s]{0,20}\b(?:right away|immediately|at once|straight away)\b/.test(s)
  )
    out.push(set('house_rules.delivery', 'now'));
  return out;
}

/** Every rule the sources state, each with its sentence and source; one per setting and value, the first kept. */
export function learnRules(sources: readonly LearnSource[]): LearnedRule[] {
  const seen = new Set<string>();
  const out: LearnedRule[] = [];
  for (const { source, text } of sources) {
    for (const sentence of sentencesOf(text)) {
      for (const found of rulesIn(sentence)) {
        const key = `${found.key}\u0000${found.value.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ ...found, sentence, source });
        if (out.length >= LEARNED_MAX) return out;
      }
    }
  }
  return out;
}
