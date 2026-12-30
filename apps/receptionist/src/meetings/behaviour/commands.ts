// Who may tell the assistant what in a meeting (PANT-4524). One closed set of commands, one table, whatever they come
// by: what is said in the room, the operator's page (with the command line, the API and MCP), and later the meeting's
// chat. Code decides it, never the model, and nothing that is said there can add a line to the table.
//
// By voice the operator is `confirmed` when they tapped "This is me" on their tile in the signed-in page, and `likely`
// by a name on a tile, which anybody can type. Both are enough to make the assistant quieter, or as it was before that;
// never to have it run the meeting, or to send, book, share or show anything.
import { UNNAMED_SPEAKER } from '../../contracts/meeting.js';
import { plain } from './text.js';

export const MEETING_COMMANDS = [
  /** Quiet for the rest of the meeting. */
  'quiet_rest',
  /** Quiet for a while, then as it was before. */
  'quiet_now',
  'speak_again',
  'only_notes',
  'take_part',
  'run_it',
  'leave',
] as const;
export type MeetingCommand = (typeof MEETING_COMMANDS)[number];

export type CommandSource = 'voice' | 'page';
/**
 * `host`: the meeting service marks them as its host, and they are not the operator. No way in reports that mark yet,
 * so today nobody is. `unsure`: a voice without a name, or one with the operator's name where that is not enough.
 */
export type VoiceRole = 'confirmed' | 'likely' | 'host' | 'other' | 'unsure';

/** How long "for now" is. */
export const QUIET_NOW_MS = 3 * 60_000;
/** How long the assistant waits, silent, for the page to say who gave it a command. */
export const NAME_WAIT_MS = 3_000;

export const isOperator = (role: VoiceRole): boolean => role === 'confirmed' || role === 'likely';

// `take_part` and `run_it` only on the page. Anybody can send it away, as before (leave-phrase.ts).
const OPERATOR = ['quiet_rest', 'quiet_now', 'speak_again', 'only_notes', 'leave'] as const;
const BY_VOICE: Readonly<Record<VoiceRole, readonly MeetingCommand[]>> = {
  confirmed: OPERATOR,
  likely: OPERATOR,
  host: ['quiet_now', 'leave'],
  other: ['leave'],
  // So that the operator is obeyed for the moment also when nobody can say who spoke; nothing of it lasts.
  unsure: ['quiet_now', 'leave'],
};

/**
 * What becomes of a command given in the room: the one that is carried out, or undefined when they may not give it.
 * `quietBy`: where the quiet it is in now came from. One from the page is lifted by a confirmed operator only.
 */
export function decideCommand(
  role: VoiceRole,
  asked: MeetingCommand,
  quietBy?: CommandSource,
): MeetingCommand | undefined {
  if (asked === 'speak_again' && quietBy === 'page' && role !== 'confirmed') return undefined;
  const pauses = (role === 'host' || role === 'unsure') && (asked === 'quiet_rest' || asked === 'only_notes');
  const command = pauses ? 'quiet_now' : asked;
  return BY_VOICE[role].includes(command) ? command : undefined;
}

/** The names of `tiles` that are one of `names`. */
export function tilesNamed(tiles: readonly string[], names: readonly string[]): string[] {
  const wanted = new Set(names.map(plain).filter((name) => name !== ''));
  return tiles.filter((tile) => wanted.has(plain(tile)));
}

/** The name on the tile that spoke; undefined where the way in could not say. */
export const nameOnTile = (label: string | undefined): string | undefined => {
  const name = label?.trim();
  return name === undefined || name === '' || name === UNNAMED_SPEAKER ? undefined : name;
};

/** Which person in the room is the operator, as far as that is known. */
export interface OperatorSign {
  sign: 'confirmed' | 'likely' | 'unknown';
  /** Their place in the list of people. */
  n?: number;
  /** Whether any name of the operator is known at all. */
  named: boolean;
}

export interface OperatorVoice {
  /** Everybody in the room by name; undefined while somebody's is not known. */
  roster(tiles: readonly string[] | undefined): void;
  /**
   * "This is me", tapped on a person; without a name, the operator says only that they are there, and it is the one
   * tile with one of their names. The name, or undefined when it is not exactly one.
   */
  confirm(name?: string): string | undefined;
  who(label: string | undefined): VoiceRole;
  sign(): OperatorSign;
}

/** Recognises the operator among the people of one meeting. */
export function createOperatorVoice(deps: {
  /** The names the operator goes by. */
  names(): readonly string[];
  /** The meeting came from the operator's own calendar, or they sent the assistant there. */
  sentByOperator: boolean;
  /** The operator said that they will not be there: then a name says nothing, only the tap counts. */
  staysAway?(): boolean;
  /** The tiles the service marks as host. */
  hosts?(): readonly string[];
}): OperatorVoice {
  let tiles: readonly string[] | undefined;
  /** The tile the operator tapped, for as long as it is there. */
  let mine: string | undefined;
  const only = (names: readonly string[]): string | undefined => {
    const found = tilesNamed(tiles ?? [], names);
    return found.length === 1 ? found[0] : undefined;
  };
  const operator = (): { sign: 'confirmed' | 'likely'; tile: string } | undefined => {
    const tapped = mine === undefined ? undefined : only([mine]);
    if (tapped !== undefined) return { sign: 'confirmed', tile: tapped };
    if (!deps.sentByOperator || deps.staysAway?.() === true) return undefined;
    const tile = only(deps.names());
    return tile === undefined ? undefined : { sign: 'likely', tile };
  };
  return {
    roster(next) {
      tiles = next;
      if (mine !== undefined && next !== undefined && tilesNamed(next, [mine]).length === 0) mine = undefined;
    },
    confirm(name) {
      mine = only(name === undefined ? deps.names() : [name]) ?? mine;
      return only(name === undefined ? deps.names() : [name]);
    },
    who(label) {
      const name = nameOnTile(label);
      if (name === undefined) return 'unsure';
      const found = operator();
      if (found !== undefined && plain(found.tile) === plain(name)) return found.sign;
      if (tilesNamed([name], deps.hosts?.() ?? []).length === 1) return 'host';
      // The tapped name on two tiles: one of them is the operator, whatever they had said before.
      if (mine !== undefined && plain(mine) === plain(name)) return 'unsure';
      return tilesNamed([name], deps.names()).length === 1 && deps.staysAway?.() !== true ? 'unsure' : 'other';
    },
    sign() {
      const found = operator();
      return {
        sign: found?.sign ?? 'unknown',
        ...(found === undefined ? {} : { n: (tiles ?? []).indexOf(found.tile) }),
        named: mine !== undefined || deps.names().some((name) => plain(name) !== ''),
      };
    },
  };
}
