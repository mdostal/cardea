// "Please leave the meeting" (j3-meeting-screening, D26): anybody in a meeting can send the receptionist
// away, and code decides that they did, not the model. A request is one whole part of what was said (the
// words between two punctuation marks) that asks to leave and says nothing else, so the same words inside
// another sentence ("I have to leave the meeting at noon", "please leave a message") are not one.
// English, like the other fixed phrases; docs/meetings.md lists what works. What it misses, the model can
// still decide, and the host of the meeting can always remove the receptionist.
import { clauses, plain } from "./text.js";

const MEETING =
  "(?:(?:the|this|our) (?:meeting|call|conversation|room|line|chat))";
/** Verbs that send somebody away with nothing after them. */
const GO = `(?:leave|exit|quit|go|go away|get out|get off|drop off|drop out|hang up|disconnect|log off|sign off|step out)`;
/** The same with what is left. */
const GO_FROM = `(?:(?:leave|exit|quit|get off|get out of|drop off|drop out of|disconnect from|hang up) ${MEETING}|leave us(?: alone)?|go away|remove yourself(?: from ${MEETING})?)`;
const BEFORE =
  "(?:(?:please|now|ok|okay|and|so|well|then|just|hey|hi|hello|assistant|ai assistant|robot|bot|sorry) )*";
const AFTER =
  "(?: (?:please|now|right now|right away|immediately|at once|thanks|thank you|then|assistant|ai assistant|robot|bot|goodbye|bye))*";
/** "I want you to", "we have to ask you to", "you need to". */
const TOLD = `(?:(?:i|we) (?:really )?(?:want|need|would like|d like|would prefer|d prefer|have to ask|must ask|need to ask|want to ask|am asking|are asking|ask|id like|wed like) you to|(?:id|wed|im|were) (?:like|prefer|asking) you to|you (?:must|should|need to|have to|had better)|(?:can|could|would|will) you(?: please)?(?: just)?|its time for you to|it is time for you to)`;
const MIND = `would you mind (?:leaving|dropping off|hanging up|exiting)(?: ${MEETING})?`;
/** Leave to go, which people in a group also give each other. */
const ALLOWED = `(?:you (?:can|may|are free to)|youre free to) (?:please )?(?:(?:now )?${GO}|${GO_FROM})`;

const whole = (pattern: string) => new RegExp(`^${BEFORE}${pattern}${AFTER}$`);
const REQUESTS = [
  whole(GO_FROM),
  whole(`${TOLD} (?:please )?(?:now )?(?:${GO_FROM}|${GO})`),
  whole(MIND),
];
const PERMISSION = whole(ALLOWED);
/** "Please leave", "leave now": the bare verb needs one of these, or the receptionist's name. */
const BARE = whole(GO);
const URGED =
  /\b(?:please|now|immediately|right away|at once|assistant|robot|bot)\b/;

export interface LeaveContext {
  receptionistName: string;
  /** More than one other person is in the conversation, so "you can go" may be meant for somebody else. */
  group: boolean;
}

/** True when `text` asks the receptionist to leave. */
export function asksToLeave(
  text: string,
  { receptionistName, group }: LeaveContext,
): boolean {
  const name = plain(receptionistName);
  let named = false;
  const parts = clauses(text).map((part) => {
    if (name === "" || !` ${part} `.includes(` ${name} `)) return part;
    named = true;
    return ` ${part} `.replace(` ${name} `, " ").trim();
  });
  return parts.some(
    (part) =>
      REQUESTS.some((request) => request.test(part)) ||
      (PERMISSION.test(part) && (named || !group || URGED.test(part))) ||
      (BARE.test(part) && (named || URGED.test(part))),
  );
}

// Ending the meeting for everybody (s16-closing, D104). Words that ask for it start the closing: the receptionist
// says that it is ending the call and waits, so a sentence that is caught by mistake can still be taken back.
const END_IT = `(?:(?:end|cancel|close|close out|finish|stop|wrap up|cut|cut off|kill|terminate|hang up|hang up on|get off) ${MEETING}|(?:kick|throw|boot|drop|get) (?:us|everyone|everybody|all of us)(?: all)? (?:out|off)(?: of ${MEETING}| ${MEETING})?|(?:end|wrap up|cut|call) it(?: here| there| a day| off)?|hang up(?: now)?|wrap(?: this| things)? up)`;
const LEAD =
  "(?:(?:how about|what if) (?:we|you)|(?:can|could|would|will|shall|should) (?:we|you)|why dont (?:we|you)|lets|let us|(?:do you know|do you know how|are you able|is there a way|try|go ahead and|you can|we can|you may|we should|i want|i want you|i would like|i would like you|id like|id like you|i need you|im ready|we are ready|were ready|its time) ?(?:how )?(?:to)?)";
const SOFTLY = "(?:(?:just|please|now|go ahead and|maybe|then) )*";
const END_CLAUSE = new RegExp(
  `^${BEFORE}(?:${LEAD} )?${SOFTLY}${END_IT}(?: (?:for (?:everyone|everybody|us|all of us|me)|please|now|here|then|there))*${AFTER}$`,
);
/** "Wrap it up" and "hang up" by themselves are said to each other too: they count with one other person only. */
const PLAINLY_MEETING = new RegExp(
  `(?:${MEETING}|\\b(?:us|everyone|everybody)\\b)`,
);

/** True when `text` asks for the meeting to be over. */
export function asksToEnd(
  text: string,
  { receptionistName, group }: LeaveContext,
): boolean {
  const name = plain(receptionistName);
  return clauses(text).some((part) => {
    const bare =
      name === "" ? part : ` ${part} `.replace(` ${name} `, " ").trim();
    return (
      END_CLAUSE.test(bare) &&
      (!group || bare !== part || PLAINLY_MEETING.test(bare))
    );
  });
}

const YES =
  /^(?:(?:oh|well|um|uh) )?(?:yes|yeah|yep|yup|sure|ok|okay|alright|all right|please|absolutely|of course|correct|right|go ahead|do it|end it|sounds good|thats (?:fine|it|all|good)|that is (?:fine|it|all)|that works|bye|goodbye|good bye|thanks|thank you|no thats (?:it|all)|nope thats (?:it|all)|nothing else)\b/;
const WAIT =
  /\b(?:wait|hold on|hang on|one more|not yet|dont|do not|actually|before (?:you|we)|another (?:thing|question)|keep going|stay)\b/;

/** Whether what is said after "I am ending the call now, unless there is something else" lets it. Anything unclear goes on. */
export function agreesToEnd(text: string): boolean {
  const words = plain(text);
  return YES.test(words) && !WAIT.test(words) && !text.includes("?");
}
