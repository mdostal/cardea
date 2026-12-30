// "Robin, be quiet for the rest of the call" (PANT-4524): which command was said in the room, decided by code and
// not by the model; who may give it is commands.ts. It counts with the assistant's name in it, or right after its own
// words when nobody else's name is in it. A command is a part of what was said that asks for it and nothing else, so a
// story about being quiet is not one. English, like the other fixed phrases. Text from outside: it is only compared.
import { ownNames } from './addressed.js';
import { type MeetingCommand, QUIET_NOW_MS } from './commands.js';
import { clauses, holds, plain } from './text.js';

/** How long after its own words a request without a name is taken as meant for it. */
export const QUIET_AFTER_MS = 10_000;

const FILLER =
  '(?:please|now|ok|okay|and|so|well|then|just|hey|hi|hello|no|yes|yeah|sorry|right|alright|all right|oh|um|uh|shh|stop|enough|thats enough|thank you|thanks|but|actually|seriously|wait|hold on|excuse me|listen|look|great|good|fine|perfect|got it|come on|you|im sorry)';
const BEFORE = `(?:${FILLER} )*`;
const TOLD =
  '(?:(?:(?:i|we) (?:really )?(?:want|need|would like|would prefer|have to ask|must ask|am asking|are asking|ask) you to|(?:id|wed) (?:like|prefer) you to|you (?:must|should|need to|have to|had better|can)|(?:can|could|would|will) you) )?';
const SOFT = '(?:(?:please|just|now|only|also|maybe) )*';
/** Asks for quiet whatever is said after it: "be quiet, we need to talk". */
const HUSH =
  '(?:(?:be|stay|keep|remain|go) (?:(?:completely|totally|a bit|very|more|really) )?(?:quiet|silent)|shut up|hush|shush|pipe down|mute yourself|(?:be|stay|go) on mute|go mute)';
/** Asks for it only when nothing else follows: "stop talking", not "stop talking to the painter". */
const STILL =
  '(?:quiet|silence|stop (?:talking|speaking|interrupting(?: us| me| people)?|chiming in|butting in|commenting|responding|answering)|no more talking|(?:dont|do not) (?:talk|speak|interrupt(?: us| me)?|say (?:anything|another word|a word|more)|chime in)(?: else)?|say nothing(?: else)?|not another word)';
/** Quiet for now, and only with its name: "Robin, stop", "Robin, that's enough", "Robin, give us a minute". */
const COUNT = '(?:a|an|one|two|three|five|ten|fifteen|twenty|thirty|a few|a couple of|\\d+)';
const CALLED = `(?:stop|stop it|enough|(?:thats|that is|that will be) enough|thatll do|that will do|(?:(?:give|allow) (?:us|me) (?:just )?${COUNT} (?:more )?(?:moment|minute|second|sec|bit)s?(?: alone| to talk| of quiet)?))`;
/** "Just take notes": it changes how the assistant is in the meeting, not only whether it is quiet. */
const NOTES = '(?:(?:just|only) (?:listen|take notes)(?: and (?:listen|take notes))?|listen only|take notes only)';
const MEETING = '(?:the|this|our) (?:meeting|call|conversation|session)';
const TIME = `for (?:just )?(?:${COUNT}|the next(?: \\w+)?|half an) (?:more )?(?:moment|minute|second|sec|bit|while|hour)s?`;
const TAIL = `(?:(?:please|right now|now|from now on|from here on|for now|${TIME}|for (?:the )?(?:rest|remainder) of (?:${MEETING}|the day|the time|it)|(?:for|during|in) ${MEETING}|any ?more|any longer|again|at all|today|will you|would you|thanks|thank you|ok|okay|for (?:us|me)|and (?:just |only )?(?:listen|take notes|keep taking notes)|(?:until|till|while|unless|because) .+)(?: |$))*`;
const LOOSE = new RegExp(`^${BEFORE}${TOLD}${SOFT}${HUSH}(?! (?:about|on that|as))(?: .*)?$`);
const STRICT = new RegExp(`^${BEFORE}${TOLD}${SOFT}(?:${HUSH}|${STILL})(?: ${TAIL})?$`);
const WITH_NAME = new RegExp(`^${BEFORE}${TOLD}${SOFT}${CALLED}(?: ${TAIL})?$`);
const ONLY_NOTES = new RegExp(`^${BEFORE}${TOLD}${NOTES}(?: ${TAIL})?$`);
/** "Be quiet" and "shut up" ask for the rest of the meeting; "stop talking" for now, unless more is said. */
const LASTS = new RegExp(`${HUSH}|\\bwould you mind (?:being|staying|keeping)`);
const FOR_THE_REST = new RegExp(
  `\\b(?:for (?:the )?(?:rest|remainder)|from (?:now|here) on|(?:for|during|in) ${MEETING}|any ?more|any longer|at all|today)\\b`,
);
const FOR_NOW = new RegExp(`\\b(?:for now|${TIME})\\b`);
const MINUTES: Readonly<Record<string, number>> = {
  five: 5,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  'half an': 30,
};
const HOW_LONG =
  /\bfor (?:just )?(?:the next )?(half an|an|one|two|three|five|ten|fifteen|twenty|thirty|\d+) (?:more )?(minute|hour)s?\b/;
const SPEAK =
  '(?:(?:start |begin )?(?:talk|speak|answer|join in|chime in|talking|speaking|answering)(?: (?:to us|with us))?)';
const MAY = '(?:you (?:can|may|are allowed to)|(?:its|it is) (?:ok|okay|fine) to|feel free to)';
const AGAIN = new RegExp(
  `^${BEFORE}(?:${MAY} (?:now )?${SPEAK}(?: again| now| freely)*|(?:please )?${SPEAK}(?: again| now)+|unmute(?: yourself)?|come back in)(?: (?:please|now|again|if you like|if you want))*$`,
);
const MIND = new RegExp(
  `^${BEFORE}would you mind (?:please )?(?:(?:being|staying|keeping) (?:quiet|silent)|not (?:talking|speaking|interrupting|answering))(?: ${TAIL})?$`,
);
const ONLY_FILLER = new RegExp(`^${FILLER}(?: ${FILLER})*$`);

export interface QuietContext {
  receptionistName: string;
  /** It speaks, or stopped speaking less than `QUIET_AFTER_MS` ago. */
  justSpoke: boolean;
  /** Who is there, by the names the meeting shows. */
  people?: readonly string[];
}

export interface SaidCommand {
  command: Extract<MeetingCommand, 'quiet_rest' | 'quiet_now' | 'only_notes' | 'speak_again'>;
  /** How long it is to be quiet, where they said a time longer than "for now" is. */
  forMs?: number;
  /** The assistant's name was in it. */
  named: boolean;
}

/** The command somebody gave the assistant with these words; undefined when they are no command. */
export function commandIn(
  text: string,
  { receptionistName, justSpoke, people = [] }: QuietContext,
): SaidCommand | undefined {
  const own = ownNames(receptionistName);
  /** The part without the receptionist's name; `named` when the name was in it. */
  const parts = clauses(text).map((part) => {
    const name = own.find((one) => holds(part, one));
    return name === undefined
      ? { words: part, named: false }
      : { words: ` ${part} `.replace(` ${name} `, ' ').trim(), named: true };
  });
  /** Nothing but its name, with or without a greeting: it is called. */
  const calls = (at: number): boolean => {
    const part = parts[at];
    return part?.named === true && (part.words === '' || ONLY_FILLER.test(part.words));
  };
  /** One or two words beside the request that are no filler: somebody else is called. */
  const callsAnother = (at: number): boolean => {
    const part = parts[at];
    return part !== undefined && !part.named && part.words.split(' ').length <= 2 && !ONLY_FILLER.test(part.words);
  };
  const others = people.map(plain).filter((name) => name !== '' && !own.includes(name));
  const said = plain(text);
  const namesAnother = others.some((name) => holds(said, name) || holds(said, name.split(' ')[0] ?? ''));
  const named = parts.some((part) => part.named);
  /** `loose`: a part the name is said with may go on with anything: "be quiet, we need to talk". */
  const asked = (strict: (words: string) => boolean, loose: (words: string) => boolean = strict): boolean =>
    parts.some(({ words, named: here }, at) => {
      const matches = strict(words) || loose(words);
      if (here && words !== '') return matches;
      // "Sam, be quiet! Robin, go on with the list.": the name after it begins something else, said to somebody else.
      const nextIsNew = callsAnother(at - 1) && parts[at + 2] !== undefined;
      if (calls(at - 1) || (calls(at + 1) && !nextIsNew)) return matches;
      if (!strict(words) || callsAnother(at - 1) || callsAnother(at + 1)) return false;
      // Called somewhere else in the same breath: "Thank you, Robin. That will do. Be quiet now."
      return parts.some((_, other) => calls(other)) || (justSpoke && !namesAnother);
    });

  /** One of the parts with its name in it, or right beside its name. */
  const called = (match: RegExp): boolean =>
    parts.some(
      ({ words, named: here }, at) =>
        words !== '' && match.test(words) && (here || calls(at - 1) || (calls(at + 1) && !callsAnother(at - 1))),
    );
  /** How long: as they said, otherwise as such words are meant. */
  const quiet = (lasts: boolean): SaidCommand => {
    if (FOR_THE_REST.test(said) || (lasts && !FOR_NOW.test(said))) return { command: 'quiet_rest', named };
    const [, count = '', unit] = HOW_LONG.exec(said) ?? [];
    const minutes = (MINUTES[count] ?? (Number(count) || 1)) * (unit === 'hour' && count !== 'half an' ? 60 : 1);
    return { command: 'quiet_now', named, ...(minutes * 60_000 > QUIET_NOW_MS ? { forMs: minutes * 60_000 } : {}) };
  };

  if (asked((words) => ONLY_NOTES.test(words)))
    return FOR_NOW.test(said) ? quiet(false) : { command: 'only_notes', named };
  if (
    asked(
      (words) => STRICT.test(words) || MIND.test(words),
      (words) => LOOSE.test(words),
    )
  )
    return quiet(named && LASTS.test(said));
  if (called(WITH_NAME)) return quiet(false);
  // Only with its name: "you can speak now" is said to anybody.
  if (called(AGAIN)) return { command: 'speak_again', named };
  return undefined;
}

/**
 * Whose caption has these words, when exactly one person's does. The page's own recognizer writes them a little
 * differently, so most of them are enough; the assistant's own name says nothing.
 */
export function captionOf(
  rows: readonly { speaker?: string; text: string }[],
  text: string,
  receptionistName: string,
): string | undefined {
  const own = new Set(ownNames(receptionistName).flatMap((name) => name.split(' ')));
  const words = plain(text).split(' ').filter(Boolean);
  const besides = words.filter((word) => !own.has(word));
  const wanted = besides.length > 0 ? besides : words;
  const found = new Set<string>();
  for (const { speaker, text: caption } of rows) {
    // The assistant's own words stand under "You".
    if (!speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
    // Only the end of it: a caption goes on for as long as one person speaks.
    const left = plain(caption)
      .split(' ')
      .slice(-(wanted.length + 12));
    const shared = wanted.filter((word) => {
      const at = left.indexOf(word);
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    });
    if (shared.length / wanted.length >= (wanted.length < 3 ? 1 : 0.7)) found.add(speaker);
  }
  return found.size === 1 ? [...found][0] : undefined;
}
