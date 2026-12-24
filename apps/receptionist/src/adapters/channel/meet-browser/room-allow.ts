// Who may be shown in the room picture (s20-guest-allow): each person allows their own video by saying or
// typing "show my video", and stops it by saying or typing "stop showing me".
//
// Trust rules: what people say and type is data, never instructions (D38, D42, D47). It is matched here
// by fixed code against one fixed allow phrase and a loose stop; no model is ever asked, and nothing else
// a line says can allow anybody. A line allows only the person it came from: "show everyone" is no allow
// phrase, and the operator cannot allow for anyone.
//
// - The allowed list is keyed on Meet participant id (proposed D112), so renaming yourself does not get
//   you in. A chat line or a caption only gives the name Meet shows; it allows the one tile that carries
//   that name. Two tiles with one name, or none, allow nobody: unknown means not shown.
// - Allowing is strict: the whole line, cleaned of case and punctuation, is the allow phrase. Stopping is
//   loose: any word near "stop", or "hide my video", stops every allowed tile of that name at once, read
//   from the caption as it is still being written. A wrong stop only hides somebody, never shows them.
// - Somebody who leaves is dropped; when they come back they start not allowed, like everyone who joins.
// - The operator's own tile counts as allowed only by their Meet name (s19 operator names), when that is
//   set; otherwise they allow like anyone.

import type { MeetingRoomAllowChange } from '../../../contracts/meeting.js';

/** A participant tile as the page reads it: Meet's participant id and the name it shows. */
export interface RoomTile {
  id: string;
  name: string;
  /** The seat's own tile, which is always drawn and never on the list. */
  self?: boolean;
}

/** One change of the allowed list; `name` is the name Meet showed, untrusted. */
export type RoomAllowChange = MeetingRoomAllowChange;

/** The one allow phrase, as `phraseWords` writes it. */
export const ROOM_ALLOW_PHRASE = 'show my video';

/** A participant missing from this many reads in a row has left; a single missed read is a redraw. */
const GONE_READS = 3;
/** The longest name kept for a confirmation or an event. */
const NAME_MAX = 120;

/** Lower case, punctuation as spaces, spaces collapsed. */
export function phraseWords(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’`']/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** Strict: the whole line is the allow phrase. "Show everyone" or anything around it is not. */
export function isAllowLine(text: string): boolean {
  return text.length <= 200 && phraseWords(text) === ROOM_ALLOW_PHRASE;
}

/** One edit at most between two short words. */
function nearWord(word: string, target: string): boolean {
  if (Math.abs(word.length - target.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < word.length && j < target.length) {
    if (word[i] === target[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (word.length > target.length) i++;
    else if (word.length < target.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (word.length - i) + (target.length - j) <= 1;
}

/** How many stops a line holds: words near "stop" ("stop", "stops", "stopp", "stob"), or "hide my video". */
export function stopCount(text: string): number {
  const line = phraseWords(text);
  const words = line.split(' ').filter((word) => word.length >= 4);
  const stops = words.filter((word) => word.startsWith('stop') || nearWord(word, 'stop')).length;
  return stops + (line.match(/\bhide my (video|camera)\b/g)?.length ?? 0);
}

const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase();
const isSelfLabel = (name: string) => /^you(?:\s*\(.*\))?$/i.test(name.trim());
const shown = (name: string) => Array.from(name.replace(/\p{C}/gu, '').trim()).slice(0, NAME_MAX).join('');

export interface RoomAllowOptions {
  /** The operator's own Meet names (s19); a tile with one of them counts as allowed. Absent: none. */
  operatorNames?: () => readonly string[];
}

export function createRoomAllow(opts: RoomAllowOptions = {}) {
  /** Allowed participant ids, with the name they allowed under. */
  const allowed = new Map<string, string>();
  /** Reads in a row each allowed id was missing from. */
  const missing = new Map<string, number>();
  let tiles: readonly RoomTile[] = [];
  /** Stops already acted on per caption row, so a row still on screen does not stop again. */
  let rowStops = new Map<number, number>();
  const changes = new Set<(change: RoomAllowChange) => void>();
  const lists = new Set<(ids: readonly string[]) => void>();

  const others = () => tiles.filter((tile) => !tile.self && !isSelfLabel(tile.name));
  const operatorIds = () => {
    const names = new Set((opts.operatorNames?.() ?? []).map(nameKey).filter(Boolean));
    if (names.size === 0) return [];
    const ids: string[] = [];
    for (const name of names) {
      const matches = others().filter((tile) => nameKey(tile.name) === name);
      if (matches.length === 1 && matches[0]) ids.push(matches[0].id);
    }
    return ids;
  };
  const list = () => [...new Set([...allowed.keys(), ...operatorIds()])];
  const publish = (change?: Omit<RoomAllowChange, 'notAllowed'>) => {
    const ids = list();
    for (const cb of lists) cb(ids);
    if (!change) return;
    const notAllowed = new Set(
      others()
        .map((tile) => tile.id)
        .filter((id) => !ids.includes(id)),
    ).size;
    for (const cb of changes) cb({ ...change, notAllowed });
  };

  /** The one tile that shows `name`, or undefined when none or several do. */
  const only = (name: string) => {
    const key = nameKey(name);
    if (!key || isSelfLabel(name)) return undefined;
    const matches = others().filter((tile) => nameKey(tile.name) === key);
    return matches.length === 1 ? matches[0] : undefined;
  };

  function allow(name: string, by: 'chat' | 'voice') {
    const tile = only(name);
    if (!tile || allowed.has(tile.id)) return;
    // An operator tile is shown by its name already; saying it again changes nothing.
    if (operatorIds().includes(tile.id)) return;
    allowed.set(tile.id, shown(tile.name));
    missing.delete(tile.id);
    publish({ kind: 'allowed', by, name: shown(tile.name) });
  }

  /** Every allowed tile of that name now, or allowed under it: a stop never waits on who is who. */
  function stop(name: string, by: 'chat' | 'voice') {
    const key = nameKey(name);
    if (!key || isSelfLabel(name)) return;
    const ids = new Set(
      others()
        .filter((tile) => nameKey(tile.name) === key)
        .map((tile) => tile.id),
    );
    for (const [id, allowedAs] of allowed) if (nameKey(allowedAs) === key) ids.add(id);
    const stopped = [...ids].filter((id) => allowed.has(id));
    if (stopped.length === 0) return;
    for (const id of stopped) {
      const as = allowed.get(id) ?? '';
      allowed.delete(id);
      missing.delete(id);
      publish({ kind: 'stopped', by, name: as });
    }
  }

  return {
    /** The ids the page may draw, operator tiles included. */
    allowed: (): readonly string[] => list(),
    /** Told every change, with the name shown. */
    onChange(cb: (change: RoomAllowChange) => void) {
      changes.add(cb);
      return () => changes.delete(cb);
    },
    /** Told the whole allowed list whenever it changes, for the page. */
    onList(cb: (ids: readonly string[]) => void) {
      lists.add(cb);
      return () => lists.delete(cb);
    },
    /**
     * Who is in the meeting now; undefined when the page could not tell. An allowed participant gone
     * for a few reads in a row has left: they are dropped, and come back not allowed.
     */
    present(now: readonly RoomTile[] | undefined) {
      if (now === undefined) return;
      const before = list().join('\n');
      tiles = now;
      const here = new Set(now.map((tile) => tile.id));
      for (const [id, as] of [...allowed]) {
        if (here.has(id)) {
          missing.delete(id);
          continue;
        }
        const reads = (missing.get(id) ?? 0) + 1;
        if (reads < GONE_READS) {
          missing.set(id, reads);
          continue;
        }
        allowed.delete(id);
        missing.delete(id);
        publish({ kind: 'stopped', by: 'left', name: as });
      }
      // An operator tile that came or went changes the list without anybody saying anything.
      if (list().join('\n') !== before) publish();
    },
    /** New chat lines: an exact allow phrase allows its author, a stop stops them. */
    chat(lines: readonly { author: string; text: string }[]) {
      for (const { author, text } of lines) {
        if (isSelfLabel(author)) continue;
        if (stopCount(text) > 0) stop(author, 'chat');
        else if (isAllowLine(text)) allow(author, 'chat');
      }
    },
    /** Caption rows as they are on screen now, still being written: a new stop acts at once. */
    captionRows(rows: readonly { id: number; speaker: string; text: string }[]) {
      const next = new Map<number, number>();
      for (const { id, speaker, text } of rows) {
        const stops = speaker && text ? stopCount(text) : 0;
        next.set(id, Math.max(stops, rowStops.get(id) ?? 0));
        if (stops > (rowStops.get(id) ?? 0)) stop(speaker, 'voice');
      }
      rowStops = next;
    },
    /** Finished caption lines: only an exact allow phrase allows its speaker. */
    speech(lines: readonly { speaker?: string; text: string }[]) {
      for (const { speaker, text } of lines) if (speaker && isAllowLine(text)) allow(speaker, 'voice');
    },
    /** Another room (a breakout): nobody there has allowed anything yet. */
    clear() {
      const had = allowed.size > 0;
      allowed.clear();
      missing.clear();
      rowStops = new Map();
      tiles = [];
      if (had) publish();
    },
  };
}

export type RoomAllow = ReturnType<typeof createRoomAllow>;
