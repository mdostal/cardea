// How a caller is told that the call is recorded (PANT-4294). The operator chooses the wording; the rules
// here do not move, whatever it is:
//
// - the caller is told before anything is asked;
// - code reads the words that will be said (`saysRecorded`). It knows a short list of plain English
//   statements and nothing else: a sentence it does not know, a denial, a "may be recorded" or another
//   language is not a statement, and then the long sentence is said as well, first;
// - a greeting that says the call is not recorded loses that sentence while the call is recorded.
//
// No model has a part in it. No imports: the wizard, the settings and the channels read this file.

/**
 * The long wording, and what is said whenever another one would not tell the caller plainly. It names the
 * phrase that stops the recording, because the stop detector only knows a short list of phrases.
 */
export const RECORDING_ANNOUNCEMENT =
  'This call is being recorded. If you would rather it was not, say "stop recording" at any time.';

/** The short wording as a sentence of its own, for a greeting it cannot be woven into. */
export const SHORT_ANNOUNCEMENT = 'This call is on a recorded line.';
/** The same inside a greeting. */
export const WOVEN = ', on a recorded line.';

/** `short`, `long`, or the operator's own sentence. Absent (stored before there was a choice), long. */
export type RecordingWording = string;
export const LONG_WORDING = 'long';
export const SHORT_WORDING = 'short';
export const OWN_WORDING_MAX = 300;

/** Abbreviations whose full stop does not end a sentence. */
const ABBREVIATION = /(?:^|[\s("“])(?:dr|mr|mrs|ms|prof|st|vs|mt|[a-z](?:\.[a-z])*)\.$/i;
/** Those of a company's name, which often do end one: only more of the name follows them in the same sentence. */
const COMPANY = /\b(?:inc|ltd|co|corp)\.$/i;
const MORE_COMPANY = /^(?:inc|ltd|llc|kg|corp)\b|^&/i;

/** The sentences of a text, each with its own end; one after a known abbreviation stays with the one before. */
function sentencesOf(text: string): string[] {
  const found: string[] = [];
  let held = '';
  const pieces = text
    .trim()
    .split(/(?<=[.!?…]["”’')]*)\s+/u)
    .filter((piece) => piece !== '');
  for (const [i, piece] of pieces.entries()) {
    held = held === '' ? piece : `${held} ${piece}`;
    if (ABBREVIATION.test(held) || (COMPANY.test(held) && MORE_COMPANY.test(pieces[i + 1] ?? ''))) continue;
    found.push(held);
    held = '';
  }
  if (held !== '') found.push(held);
  return found;
}

/** Lower case, contractions of "not" opened, one space between words, a sentence's own marks kept. */
const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\bcan(?:no|')t\b/g, 'can not')
    .replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not')
    .replace(/\s+/g, ' ')
    .trim();

/** The reasons a statement may give: "for quality and training purposes". */
const PURPOSE =
  '(?:our |your |internal )?(?:quality|training|safety|security|accuracy|reference|compliance|records|notes)(?: assurance| control)?';
/**
 * What may follow the statement in its sentence: nothing, or one of these. Any other ending may change what it says
 * ("from tomorrow on", "but only in dreams"), so it is no plain statement.
 */
const ENDS = `(?=(?: and transcribed)?(?: for ${PURPOSE}(?:(?:,|,? and) ${PURPOSE})*(?: purposes| reasons)?)?(?:,? (?:thanks|thank you))?["”’')]*[.!…]*["”’')]*$)`;
const THIS_CALL = '(?:this|the|your|our|every|each) (?:phone |telephone )?(?:call|line|conversation)';
const STATEMENTS: readonly RegExp[] = [
  `\\b${THIS_CALL} (?:is|is being|will be|gets) (?:being )?(?:audio )?recorded${ENDS}`,
  `\\b(?:all|our|all our|all of our) (?:phone )?(?:calls|lines|conversations) are (?:being )?recorded${ENDS}`,
  `\\bon a recorded (?:phone )?(?:line|call)${ENDS}`,
  `\\b(?:this|it) is a recorded (?:phone )?(?:line|call)${ENDS}`,
  `\\b(?:i am|i'm|we are|we're) recording (?:this|the|your|our) (?:phone )?(?:call|conversation)${ENDS}`,
  `\\b(?:i|we) record (?:this|all|all our|every|our) (?:phone )?(?:calls?|conversations?)${ENDS}`,
].map((source) => new RegExp(source));

/** Words that take a statement back, or make it something other than plainly so now. */
const UNSURE =
  /\b(?:not|never|no|none|nobody|nothing|nowhere|neither|nor|without|hardly|barely|may|might|could|can|would|should|if|unless|until|when|whenever|once|after|before|sometimes|usually|often|perhaps|maybe|possibly|almost|nearly|supposedly|allegedly|used to|pretend|imagine|stopped|off|only|tomorrow|later|soon|next|dreams?|in theory)\b|\?/;
/** What the caller may do about it: "If you would rather it was not, say ...". It takes nothing back. */
const WAY_OUT = /^(?:if|should) you\b.*\b(?:say|tell|ask|let|press|hang up)\b/;
/** Said about the recording itself, inside a way out as well: "this call is not recorded". */
const PLAINLY_NOT =
  /\b(?:not|never|no longer) (?:(?:ever|actually|really|currently|going to) )*(?:be |being )?(?:record|tap(?:e|ing)\b)|\b(?:nobody|nothing|no one) (?:(?:is|here|will|be|being|gets|ever) )*(?:record|tap(?:e|ing)\b)/;
const NEGATIVE =
  /\b(?:not|never|no|none|nobody|nothing|nowhere|neither|nor|without|hardly|no longer|stopped|off|un-?recorded|non-?recorded)\b/;
const OF_RECORDING = /record|\btap(?:e|ed|ing)\b/;
const TAKEN_BACK =
  /\b(?:just|only) (?:kidding|joking)\b|\b(?:is|was|that's) (?:not true|untrue|a joke|a lie|false)\b|\bignore (?:that|this|what i)\b/;

/** Said around a statement, it leaves the caller wondering whether it was meant. */
const NOT_MEANT =
  /\b(?:kidding|joking|jokes?|psych|gotcha|as if|april fools?|dreams?|or is it|or not|maybe|perhaps|not really|made (?:that|it) up|pretend(?:ing)?|nonsense|ignore that|forget (?:that|it|i))\b/;

/** Whether one sentence says the call is not recorded, or takes such a statement back. */
function denies(sentence: string): boolean {
  const said = plain(sentence);
  if (TAKEN_BACK.test(said) || PLAINLY_NOT.test(said)) return true;
  return OF_RECORDING.test(said) && NEGATIVE.test(said) && !WAY_OUT.test(said);
}

/** Whether a text says anywhere that the call is not recorded. */
export const deniesRecording = (text: string): boolean => sentencesOf(text).some(denies);

/** A sentence that asks something, with or without a question mark. */
const ASKS =
  /\?|\b(?:who|whom|whose|what|which|why|how|where|tell|say|state|give|spell|press|dial|enter|leave|describe|explain|share|provide|please|may i|can i|could i|let (?:me|us) know|i need|i(?:'d| would) like to know)\b/;
const asks = (text: string): boolean =>
  ASKS.test(plain(text).replace(/\bplease (?:note|know|be (?:aware|advised|informed))\b/g, ''));

/** Whether one sentence is the plain statement, with nothing asked in front of it. */
const states = (sentence: string): boolean => {
  const said = plain(sentence);
  // "You should know that ..." is only a lead-in.
  if (UNSURE.test(said.replace(/^(?:so |but |and )?you should know\b/, ''))) return false;
  return STATEMENTS.some((one) => {
    const at = said.search(one);
    return at !== -1 && !asks(said.slice(0, at));
  });
};

/**
 * Whether these words tell a caller plainly that the call is recorded, before they ask anything, and do not
 * take it back anywhere. Only what this check knows counts; everything else is a no.
 */
export function saysRecorded(text: string): boolean {
  const all = sentencesOf(text);
  const at = all.findIndex(states);
  return at !== -1 && !all.some((one) => denies(one) || NOT_MEANT.test(plain(one))) && !all.slice(0, at).some(asks);
}

/** Why an own sentence may not be stored, or undefined. One the check does not know is said after the long one. */
export function ownWordingProblem(text: string): string | undefined {
  if (text.length > OWN_WORDING_MAX) return `it is longer than ${OWN_WORDING_MAX} characters`;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}{}<>]/u.test(text)) return 'it holds a line break or a sign that cannot be spoken';
  if (text.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length < 3) return 'it is not a sentence';
  if (deniesRecording(text)) return 'it says that the call is not recorded, or takes it back';
  return undefined;
}

/** A wording as it is stored, or undefined when it cannot be: `short`, `long` or a sentence. */
export function parseWording(value: string): RecordingWording | undefined {
  const text = value.trim();
  const word = text.toLowerCase();
  if (word === SHORT_WORDING || word === LONG_WORDING) return word;
  return ownWordingProblem(text) === undefined ? text : undefined;
}

export type WordingKind = 'short' | 'long' | 'own';
export const wordingKind = (wording: RecordingWording = LONG_WORDING): WordingKind =>
  wording === SHORT_WORDING || wording === LONG_WORDING ? wording : 'own';

/** The names a greeting may hold: the company's or person's, and the assistant's. */
export type Names = readonly (string | undefined)[];

const quoted = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A name is only a name, whatever its words mean: "Never Too Late" takes nothing back. The checks read a text with a
 * neutral word in the place of each name, and the caller hears it with the names back in.
 */
function hiding(names: Names): { hide(text: string): string; show(text: string): string } {
  const known = [...new Set(names.map((name) => name?.trim() ?? ''))]
    .filter((name) => name.length > 1)
    .sort((a, b) => b.length - a.length);
  const word = (i: number) => `Nqx${String.fromCharCode(97 + i)}`;
  return {
    hide: (text) =>
      known.reduce((held, name, i) => {
        // The full stop of "Example Inc." belongs to the name only where the sentence goes on after it.
        const bare = name.replace(/\.$/, '');
        const end = bare === name ? '' : '(?:\\.(?=\\s+[\\p{Ll}\\d]|[,;:]))?';
        const found = new RegExp(`(?<![\\p{L}\\p{N}])${quoted(bare)}(${end})(?![\\p{L}\\p{N}])`, 'gu');
        return held.replace(found, (_all, dot: string) => (dot === '' ? word(i) : `${word(i)}z`));
      }, text),
    show: (text) =>
      known.reduce((held, name, i) => {
        const bare = name.replace(/\.$/, '');
        return held.replaceAll(`${word(i)}z`, () => `${bare}.`).replaceAll(word(i), () => bare);
      }, text),
  };
}

const ended = (text: string): string => (/[.!?…]["”’')]*$/u.test(text) ? text : `${text}.`);

/**
 * The announcement as a sentence of its own: with no greeting, or when recording starts later in a call. Never
 * without a plain statement: an own sentence the check does not know comes after the long one.
 */
export function standaloneAnnouncement(wording: RecordingWording = LONG_WORDING, names: Names = []): string {
  const kind = wordingKind(wording);
  if (kind === 'short') return SHORT_ANNOUNCEMENT;
  if (kind === 'long' || ownWordingProblem(wording) !== undefined) return RECORDING_ANNOUNCEMENT;
  const own = ended(wording.trim());
  return saysRecorded(hiding(names).hide(own)) ? own : `${RECORDING_ANNOUNCEMENT} ${own}`;
}

/** Whether the long sentence is said with an own one, which the check does not know as a plain statement. */
export const longIsAdded = (wording: RecordingWording, names: Names = []): boolean =>
  wordingKind(wording) === 'own' && standaloneAnnouncement(wording, names).startsWith(RECORDING_ANNOUNCEMENT);

/** The first words of a recorded call. `announcement` holds everything up to the statement, and is never cut off. */
export interface AnnouncedOpening {
  announcement: string;
  /** What is left of the greeting; absent when nothing is. */
  greeting?: string;
}

/** Both parts as one line, as it is said and as it is kept. */
export const spokenOpening = ({ announcement, greeting }: AnnouncedOpening): string =>
  greeting === undefined ? announcement : `${announcement} ${greeting}`;

/** A sentence that only greets: it may stay in front of the statement. */
const ONLY_GREETS =
  /^(?:hello|hi|hey|howdy|greetings|good (?:morning|afternoon|evening|day)|welcome|happy|merry|season's greetings|thanks?|thank you)\b/;
/** Who is speaking, with nothing after the name but where they are: the statement reads on from it. */
const INTRODUCES =
  /\b[Tt]his is\s+(?=(?:the|your)\s|\p{Lu})|\b[Yy]ou(?: ha|['’])ve reached\s+|\b[Yy]ou(?: a|['’])re through to\s+|\b(?:I am|I['’]m|[Ii]t is|[Ii]t['’]s)\s+(?=\p{Lu})|\p{Lu}[\p{L}'’-]*\s+here\b/u;
/** Words that make a sentence more than an introduction, so that nothing can be hung on its end. */
const MORE_THAN_A_NAME =
  /[;:–—]|\s-\s|\.\.\.|…|\b(?:we|you're|we're|is|are|was|were|will|have|has|can|closed|open|sorry|glad|happy to|here to|because|but|so|until|today|calling|recorded?|recording)\b/;

function introduces(sentence: string): boolean {
  const found = INTRODUCES.exec(sentence);
  if (found === null || asks(sentence)) return false;
  // Only what follows "this is": the lead-in has words of its own ("you have reached").
  return !MORE_THAN_A_NAME.test(plain(sentence.slice(found.index + found[0].length)));
}

/** The short statement inside a greeting: at the end of the introduction, after a hello, or in front. */
function woven(sentences: readonly string[]): { said: string[]; left: string[] } {
  const greets = (one: string) => ONLY_GREETS.test(plain(one)) && !asks(one);
  let at = 0;
  while (at < sentences.length && greets(sentences[at] as string) && !introduces(sentences[at] as string)) at += 1;
  const introduction = sentences[at];
  if (introduction !== undefined && introduces(introduction)) {
    const open = introduction.replace(/[\s.!…,]+$/u, '');
    return { said: [...sentences.slice(0, at), `${open}${WOVEN}`], left: sentences.slice(at + 1) };
  }
  // One hello may come first; anything longer waits until the caller has been told.
  const first = sentences[0];
  return first !== undefined && at > 0
    ? { said: [ended(first), SHORT_ANNOUNCEMENT], left: sentences.slice(1) }
    : { said: [SHORT_ANNOUNCEMENT], left: [...sentences] };
}

/**
 * The first words of a call that is recorded, in the wording chosen. The last check is on the words
 * themselves: whatever was chosen and however the greeting reads, the caller is told, or the long sentence is
 * said in front.
 */
export function announceRecording(
  wording: RecordingWording | undefined,
  greeting: string | undefined,
  names: Names = [],
): AnnouncedOpening {
  const { hide, show } = hiding(names);
  const opening = openingOf(wording, greeting === undefined ? undefined : hide(greeting), names);
  return {
    announcement: show(opening.announcement),
    ...(opening.greeting === undefined ? {} : { greeting: show(opening.greeting) }),
  };
}

function openingOf(
  wording: RecordingWording | undefined,
  greeting: string | undefined,
  names: Names,
): AnnouncedOpening {
  // A greeting may not say the opposite of what is true on this call. A name that only sounds like it ("Off the
  // Record") stays.
  const opposite = (one: string) =>
    denies(one) && (PLAINLY_NOT.test(plain(one)) || !(introduces(one) || ONLY_GREETS.test(plain(one))));
  const sentences = sentencesOf(greeting ?? '').filter((one) => !opposite(one));
  const parts = (said: readonly string[], left: readonly string[]): AnnouncedOpening => ({
    announcement: said.join(' '),
    ...(left.length === 0 ? {} : { greeting: left.join(' ') }),
  });
  const safe = parts([RECORDING_ANNOUNCEMENT], sentences);
  let opening: AnnouncedOpening;
  if (wordingKind(wording) !== 'short') {
    opening = parts([hiding(names).hide(standaloneAnnouncement(wording, names))], sentences);
  } else if (saysRecorded(sentences.join(' '))) {
    // The operator's greeting says it already: nothing is added.
    const at = sentences.findIndex(states) + 1;
    opening = parts(sentences.slice(0, at), sentences.slice(at));
  } else {
    const { said, left } = woven(sentences);
    opening = parts(said, left);
  }
  return saysRecorded(opening.announcement) ? opening : safe;
}
