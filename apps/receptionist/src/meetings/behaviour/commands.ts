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
/** The operator has left for good when they stayed away this long: then a guest who calls it by name is answered. */
export const OPERATOR_GONE_MS = 60_000;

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

/** A screen-share tile ("Avery Example (Presentation)", "Avery Example is presenting"): not a second person. */
const PRESENTATION = /\s*(?:\(presentation\)|is presenting|['’]s presentation)\s*$/iu;

export const isPresentationTile = (tile: string): boolean => PRESENTATION.test(tile);

/** What people put behind their name: "Avery Example (Example Studio)", "Avery Example - Studio", "Avery | Studio". */
const BEHIND = /\s*(?:[([{][^)\]}]*[)\]}]|\s[-–—|/·]\s.*)\s*$/u;

/** A name as it is compared: without what stands behind it. */
export function bareName(name: string): string {
  let bare = name.trim();
  for (let before = ''; before !== bare; ) {
    before = bare;
    bare = bare.replace(BEHIND, '');
  }
  return plain(bare) || plain(name);
}

/** The names of `tiles` that are one of `names`, whatever stands behind them; screen-share tiles are left out. */
export function tilesNamed(tiles: readonly string[], names: readonly string[]): string[] {
  const wanted = new Set(names.map(bareName).filter((name) => name !== ''));
  return tiles.filter((tile) => !isPresentationTile(tile) && wanted.has(bareName(tile)));
}

/**
 * Whether this tile could be somebody of these names all the same: a part of the name, an initial, the name the other
 * way round or with more in it, or their device. A whole other name is somebody else.
 */
export function couldBe(tile: string, names: readonly string[]): boolean {
  const shown = bareName(tile).split(' ');
  const known = names.map((name) => bareName(name).split(' ')).filter(([first]) => first !== '');
  return known.some((name) => {
    const [first = ''] = name;
    if (shown[0] === `${first}s`) return true;
    // Only a first name is known: anybody of that name may be them, unless the whole name is known too.
    if (name.length === 1) return shown[0] === first && !known.some((one) => one.length > 1 && one[0] === first);
    if (name.every((word) => shown.includes(word))) return true;
    const parts = shown.map((word) =>
      name.includes(word) ? 'word' : word.length === 1 && name.some((one) => one.startsWith(word)) ? 'initial' : 'no',
    );
    return parts.includes('word') && !parts.includes('no');
  });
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
  /** A voice with the operator's name asked it to speak again and was refused because it could not be sure. */
  liftRefused?: boolean;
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
  /** Whether they are there: `there` also for a tile that could be them, `unknown` while nobody can say. */
  present(): 'there' | 'gone' | 'unknown';
  /**
   * The one tile that is theirs, as a number that changes when the tile may be somebody else's since: a name can be
   * taken by a guest once they left. Undefined while there is no such tile.
   */
  stay(): number | undefined;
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
  let rawTiles: readonly string[] | undefined;
  let tiles: readonly string[] | undefined;
  /** The tile the operator tapped, for as long as it is there. */
  let mine: string | undefined;
  /** The last list that told everybody apart, whether one since did not, and how often their tile was a new one. */
  let settled: readonly string[] = [];
  let gap = false;
  let stays = 0;
  const only = (names: readonly string[]): string | undefined => {
    const found = tilesNamed(tiles ?? [], names);
    return found.length === 1 ? found[0] : undefined;
  };
  const operator = (): { sign: 'confirmed' | 'likely'; tile: string } | undefined => {
    const same = mine === undefined ? [] : (tiles ?? []).filter((tile) => plain(tile) === plain(mine ?? ''));
    const tapped = same.length === 1 ? same[0] : undefined;
    if (tapped !== undefined) return { sign: 'confirmed', tile: tapped };
    if (!deps.sentByOperator || deps.staysAway?.() === true) return undefined;
    const tile = only(deps.names());
    return tile === undefined ? undefined : { sign: 'likely', tile };
  };
  const who = (label: string | undefined): VoiceRole => {
    const name = nameOnTile(label);
    if (name === undefined) return 'unsure';
    const found = operator();
    if (
      found !== undefined &&
      (plain(found.tile) === plain(name) ||
        (bareName(found.tile) === bareName(name) && tilesNamed(tiles ?? [], [name]).length === 1))
    )
      return found.sign;
    if (tilesNamed([name], deps.hosts?.() ?? []).length === 1) return 'host';
    // The tapped name on two tiles: one of them is the operator, whatever they had said before.
    if (mine !== undefined && (plain(mine) === plain(name) || bareName(mine) === bareName(name))) return 'unsure';
    if (deps.staysAway?.() === true) return 'other';
    const names = deps.names().filter((one) => plain(one) !== '');
    // No name to compare with: it could be them, unless they are known by the tap.
    if (names.length === 0) return found === undefined ? 'unsure' : 'other';
    return tilesNamed([name], names).length === 1 || couldBe(name, names) ? 'unsure' : 'other';
  };
  return {
    roster(next) {
      rawTiles = next;
      const people = next?.filter((tile) => !isPresentationTile(tile));
      tiles = people;
      const theirs = mine === undefined ? deps.names() : [mine];
      // Two tiles of one name, or somebody not read: who is who shows again with the next whole list.
      if (people === undefined || tilesNamed(people, theirs).length > 1) {
        gap = true;
        return;
      }
      const [tile] = tilesNamed(people, theirs);
      const others = settled.filter((name) => name !== tile);
      // Whose old name is gone after a gap may be the one who has their name now.
      const kept =
        tile !== undefined && settled.includes(tile) && (!gap || others.every((name) => people.includes(name)));
      if (!kept) {
        stays += 1;
        mine = undefined;
      }
      settled = [...people];
      gap = false;
    },
    confirm(name) {
      const found =
        name === undefined ? only(deps.names()) : (tiles ?? []).filter((tile) => plain(tile) === plain(name));
      const tile = typeof found === 'string' ? found : found?.length === 1 ? found[0] : undefined;
      mine = tile ?? mine;
      return tile;
    },
    who,
    present() {
      if (tiles === undefined) return 'unknown';
      return tiles.some((tile) => ['confirmed', 'likely', 'unsure'].includes(who(tile))) ? 'there' : 'gone';
    },
    stay: () => (operator() === undefined ? undefined : stays),
    sign() {
      const found = operator();
      return {
        sign: found?.sign ?? 'unknown',
        ...(found === undefined ? {} : { n: (rawTiles ?? []).indexOf(found.tile) }),
        named: mine !== undefined || deps.names().some((name) => plain(name) !== ''),
      };
    },
  };
}
