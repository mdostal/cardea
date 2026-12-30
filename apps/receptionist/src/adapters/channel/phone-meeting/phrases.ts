// What a conference bridge says by itself (j3-dial-in-join, meetings plan 4.3): fixed phrases, kept as
// data, matched in code. The bridge is a machine, so nothing on these lists is ever a turn, and no
// model decides whether the receptionist was let in.
//
// The phrases are written from what the platforms' dial-in bridges are known to say, in English. They
// were not checked on a live bridge: one that is missing here is treated as a person's words, so the
// receptionist announces itself to a machine and leaves on its silence limit.
import type { MeetingPlatform } from '../../../contracts/meeting.js';

/**
 * - `bad_target`: the meeting id or the passcode is wrong;
 * - `locked`: the meeting takes nobody in any more: locked, full or over;
 * - `waiting`: the bridge keeps the receptionist outside: a lobby, or no host yet;
 * - `admitted`: it is in the meeting now;
 * - `notice`: any other prompt.
 */
export type BridgePrompt = 'bad_target' | 'locked' | 'waiting' | 'admitted' | 'notice';

type PhraseList = Readonly<Partial<Record<BridgePrompt, readonly string[]>>>;

/** Lower case, letters, digits and single spaces only: the form `normalise` gives what was heard. */
const COMMON: PhraseList = Object.freeze({
  bad_target: [
    'meeting id is not valid',
    'meeting id you entered is not valid',
    'invalid meeting id',
    'invalid passcode',
    'invalid pin',
    'incorrect passcode',
    'incorrect pin',
    'passcode you entered is incorrect',
    'passcode you entered is not valid',
    'pin you entered is not valid',
    'access code you entered is not valid',
    'that is not a valid',
    'could not find a meeting',
    'cannot find the meeting',
  ],
  locked: [
    'meeting is locked',
    'meeting has been locked',
    'conference is locked',
    'meeting has ended',
    'meeting is over',
    'meeting is full',
    'conference is full',
    'meeting has reached its capacity',
  ],
  waiting: [
    'waiting for the host',
    'wait for the host',
    'wait until the host',
    'host has not arrived',
    'host has not joined',
    'host has not yet',
    'waiting for the organizer',
    'wait for the organizer',
    'waiting for the leader',
    'wait for the leader',
    'you are in the lobby',
    'you are in the waiting room',
    'someone will let you in',
    'host will let you in',
    'someone in the meeting will let you in',
    'meeting has not started',
    'meeting has not yet started',
    'please wait to be admitted',
  ],
  admitted: [
    'you have joined the meeting',
    'you have been admitted',
    'you are in the meeting now',
    'you are now in the meeting',
    'now joining the meeting',
    'joining the meeting now',
    'host has joined',
    'organizer has joined',
  ],
  notice: [
    'you are the only participant',
    'you are the only person',
    'you are the only one here',
    'you are the first participant',
    'you are the first person',
    'you are the first one here',
    'there are no other participants',
    'in this meeting',
    'in this conference',
    'the meeting will end soon',
    'this meeting will end soon',
    'the conference will end soon',
    'this conference will end soon',
    'meeting is being recorded',
    'conference is being recorded',
    'call is being recorded',
    'recording in progress',
    'recording has started',
    'recording has stopped',
    'you are muted',
    'you are now muted',
    'you are unmuted',
    'you are now unmuted',
    'has joined the meeting',
    'has left the meeting',
    'has joined the conference',
    'has left the conference',
    'followed by the pound',
    'followed by pound',
    'followed by the hash',
    'followed by hash',
    'press pound',
    'press star',
    'press hash',
    'record your name',
    'say your name after the tone',
    'enter your meeting id',
    'enter the meeting id',
    'enter your access code',
    'enter the passcode',
    'enter the meeting passcode',
    'enter the pin',
    'enter your pin',
    'star 6 to unmute',
    'star six to unmute',
    'unmute press star 6',
    'unmute press star six',
    'unmute yourself press star 6',
    'unmute yourself press star six',
    'you have been removed from',
    'host has ended',
    'host has ended this meeting',
    'host has ended the meeting',
    'organizer has ended',
    'organizer has ended this meeting',
    'organizer has ended the meeting',
    'meeting has been ended by the host',
    'meeting has been ended by host',
    'participants in the meeting',
    'participants in the conference',
  ],
});

const BY_PLATFORM: Readonly<Record<MeetingPlatform, PhraseList>> = Object.freeze({
  zoom: { notice: ['welcome to zoom', 'enter your participant id', 'press pound to continue'] },
  google_meet: {
    bad_target: ['pin is not recognized', 'did not recognize that pin'],
    notice: ['welcome to google meet', 'there is no one else here'],
  },
  teams: {
    bad_target: ['cannot find a meeting with that id', 'conference id is not valid'],
    waiting: ['someone in the meeting should let you in soon'],
    notice: ['welcome to the audio conferencing center', 'enter the conference id', 'enter your conference id'],
  },
  webex: {
    bad_target: ['access code is not valid', 'meeting number is not valid'],
    notice: ['welcome to webex', 'enter your attendee id', 'enter your access code or meeting number'],
  },
  unknown: { notice: ['welcome to the conference', 'enter your conference id', 'enter the conference id'] },
});

/** The most telling first: one sentence that says both is taken as the first. */
const ORDER: readonly BridgePrompt[] = ['bad_target', 'locked', 'waiting', 'admitted', 'notice'];

const CONTRACTIONS: readonly [RegExp, string][] = [
  [/\bisn't\b/g, 'is not'],
  [/\bhasn't\b/g, 'has not'],
  [/\bcan't\b/g, 'cannot'],
  [/\bcouldn't\b/g, 'could not'],
  [/\bdidn't\b/g, 'did not'],
  [/\byou're\b/g, 'you are'],
  [/\byou've\b/g, 'you have'],
  [/\bthat's\b/g, 'that is'],
  [/\bthere's\b/g, 'there is'],
  [/\borganiser\b/g, 'organizer'],
  [/\brecognised\b/g, 'recognized'],
  [/\brecognise\b/g, 'recognize'],
];

function normalise(text: string): string {
  let out = text.toLowerCase().replace(/[‘’]/g, "'");
  for (const [from, to] of CONTRACTIONS) out = out.replace(from, to);
  return out
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 2_000);
}

/** The prompts of one platform that `text` holds, with how many of its words they cover. */
function found(platform: MeetingPlatform, text: string): { kinds: Set<BridgePrompt>; covered: number; words: number } {
  const heard = ` ${normalise(text)} `;
  const kinds = new Set<BridgePrompt>();
  const words = heard.trim() === '' ? [] : heard.trim().split(' ');
  const covered = new Set<number>();
  for (const kind of ORDER) {
    for (const phrase of [...(COMMON[kind] ?? []), ...(BY_PLATFORM[platform][kind] ?? [])]) {
      for (let at = heard.indexOf(` ${phrase} `); at !== -1; at = heard.indexOf(` ${phrase} `, at + 1)) {
        kinds.add(kind);
        const first = heard.slice(0, at + 1).split(' ').length - 2;
        for (let i = 0; i < phrase.split(' ').length; i += 1) covered.add(first + i);
      }
    }
  }
  return { kinds, covered: covered.size, words: words.length };
}

/**
 * What the bridge said while the receptionist is being let in, or undefined when no prompt of its
 * platform is in it. One phrase is enough: before the join nobody speaks to the receptionist.
 */
export function bridgePrompt(platform: MeetingPlatform, text: string): BridgePrompt | undefined {
  const { kinds } = found(platform, text);
  return ORDER.find((kind) => kinds.has(kind));
}

/** How much of an utterance must be prompts for it to be the bridge's. */
const BRIDGE_SHARE = 0.5;

/**
 * Whether an utterance heard in the meeting is the bridge's and not a person's: prompts make up at
 * least half of it, so a guest who quotes one inside a longer sentence is still heard.
 */
export function isBridgeSpeech(platform: MeetingPlatform, text: string): boolean {
  const { covered, words } = found(platform, text);
  return words > 0 && covered / words >= BRIDGE_SHARE;
}

/** What a bridge asks a caller for, one thing at a time. */
export type BridgeAsk = 'unmute' | 'name' | 'participant' | 'passcode' | 'meeting_id';

/** The first that is found is what is answered: "enter your participant id or press pound" is the third. */
const ASKS: readonly [BridgeAsk, RegExp][] = [
  ['unmute', /\b(star (6|six) to unmute|unmute( yourself)? press star (6|six))\b/],
  ['name', /\b(record|say|state) your (first and last |full )?name\b/],
  ['participant', /\b(participant|attendee) id\b|\bpress (the )?(pound|hash)( key)? to (continue|join|skip)\b/],
  ['passcode', /\benter (your|the)( meeting| conference)? (passcode|password|pin)\b/],
  ['meeting_id', /\benter (your|the) (meeting|conference|access) (id|code|number|pin)\b/],
];

/** What the bridge asks for here, or undefined. */
export function bridgeAsk(platform: MeetingPlatform, text: string): BridgeAsk | undefined {
  const heard = normalise(text);
  const ask = ASKS.find(([, wording]) => wording.test(heard))?.[0];
  // Google Meet and most bridges have one number to enter, which they call a PIN or an access code.
  return ask === 'passcode' && platform === 'google_meet' ? 'meeting_id' : ask;
}

/** Zoom, Teams and Webex all unmute a caller with these two keys. */
export const UNMUTE_KEYS = '*6';

/** The keys that answer it: a part of the invitation's own digits, or the key that goes on without one. */
export function keysFor(ask: BridgeAsk, digits: string): string {
  if (ask === 'unmute') return UNMUTE_KEYS;
  const parts = digits.split(/[,#]+/).filter((part) => /\d/.test(part));
  const first = parts[0];
  if (ask === 'participant' || ask === 'name' || first === undefined) return '#';
  if (ask === 'meeting_id') return `${first}#`;
  const last = parts.at(-1) as string;
  // An invitation writes `*` before a passcode to skip a step the bridge has already passed.
  return parts.length < 2 ? '#' : `${last.replace(/^\*+/, '')}#`;
}

const OVER = [
  'meeting has ended',
  'meeting is over',
  'meeting has been ended',
  'conference has ended',
  'host has ended',
  'organizer has ended',
  'you have been removed from',
];

const FAREWELL =
  /^(thank you for (calling|joining|using( \p{L}+){1,3}))?( ?(please|you (may|can)( now)?) (hang up|disconnect)( now)?)?( ?good ?bye)?$/u;
/** A service's whole sentence. "The meeting is over" is not among them: that is what people say. */
const ENDS =
  /^((this |the |your )?(meeting|conference)( call)? has (ended|been ended( by (the )?(host|organizer))?)|(the )?(meeting )?(host|organizer) has ended (this|the) (meeting|conference)( for (all|everyone))?|you have been removed from (this|the) (meeting|conference)( by (the )?(host|organizer))?)$/;

/** Whether these are only the words a service says goodbye with. */
export const isFarewell = (text: string): boolean => FAREWELL.test(normalise(text));

/**
 * Whether what was said last is a service's own sentence that the meeting is over, whole and by itself: a person who
 * mentions it says more. Somebody may still say exactly this, so whoever speaks after it is listened to.
 */
export function endsMeeting(text: string): boolean {
  const last = text
    .split(/[.!?]+/)
    .filter((sentence) => !isFarewell(sentence))
    .at(-1);
  return last !== undefined && ENDS.test(normalise(last));
}

/** Whether the bridge says that this meeting is over, or that the caller was put out of it. */
export function saysOver(text: string): boolean {
  const heard = ` ${normalise(text)} `;
  return OVER.some((phrase) => heard.includes(` ${phrase} `));
}
