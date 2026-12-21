// Breakout rooms in Google Meet (PANT-2765): where the receptionist is, and following it when sent.
//
// Rules:
// - The page is read for three things only: a prompt to join a breakout room, a prompt that the rooms
//   are closing, and the button that takes a participant in a breakout room back to the main call.
// - A room's name is the platform's text. It is kept here only to tell rooms apart and never leaves
//   this file: the runner hears a number (0 for the main room, then the order rooms were first entered).
// - A move that does not arrive within ROOM_MOVE_MS is reported `failed`: the receptionist never stays
//   in a room it was not sent to without saying so.
import type { MeetingRoomSignal } from '../../../contracts/meeting.js';

/** How long a move between rooms may take before it counts as failed. */
export const ROOM_MOVE_MS = 30_000;
/** A prompt still showing this long after its button was pressed is pressed again. */
const PRESS_AGAIN_MS = 3_000;

interface Element {
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): ArrayLike<Element>;
  closest(selector: string): Element | null;
  click(): void;
}
declare const document: Element;
declare const location: { origin: string };

/** What the tab shows about breakout rooms. `room` is a room's name: untrusted, only ever a key. */
export interface RoomView {
  prompt?: 'join' | 'close';
  room?: string;
  inRoom: boolean;
}

// Serialized into the tab. Reads dialogs and buttons only, never captions or chat. With `act`, presses
// the button of the prompt that is showing (`join`) or the way back to the main call (`return`).
export function readRooms(act: string): RoomView {
  if (location.origin !== 'https://meet.google.com') return { inRoom: false };
  const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const named = (el: Element) => `${el.getAttribute('aria-label') ?? ''} ${text(el)}`.trim();
  const buttons = (root: Element) => Array.from(root.querySelectorAll('button, [role="button"]'));
  const back = /^return to (?:the )?main (?:call|room)/i;
  const returns = buttons(document).filter(
    (b) => back.test(named(b)) && !b.closest('[role="dialog"], [role="alertdialog"]'),
  );
  const view: RoomView = { inRoom: returns.length > 0 };
  for (const dialog of Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))) {
    const said = `${dialog.getAttribute('aria-label') ?? ''} ${text(dialog)}`;
    if (!/breakout/i.test(said)) continue;
    const own = buttons(dialog);
    const closing = /breakout (?:rooms? |session )?(?:is |are |will )?(?:be )?(?:ending|closing|closed|ended|over)/i;
    const leave = own.find((b) => back.test(named(b)) || /^(?:return|ok|got it)\b/i.test(named(b)));
    if (closing.test(said) && leave) {
      view.prompt = 'close';
      if (act === 'return') leave.click();
      break;
    }
    const enter = own.find((b) => /^join\b/i.test(named(b)));
    if (enter) {
      view.prompt = 'join';
      const name =
        dialog.querySelectorAll('[data-room-name]')[0]?.getAttribute('data-room-name') ??
        said.match(/(?:invited|asked|moved) to (?:join )?(?:the )?(?:breakout room )?["“]?([^"”.?!]+)/i)?.[1];
      // A countdown in the prompt must not make the same room look like another.
      view.room = (name ?? '')
        .replace(/\d+\s*s(?:ec(?:onds?)?)?\b/gi, '')
        .trim()
        .slice(0, 120);
      if (act === 'join') enter.click();
      break;
    }
  }
  if (act === 'return' && view.prompt !== 'close') returns[0]?.click();
  return view;
}

/** What one look at the tab means: what to tell the runner, and which button to press. */
export interface RoomStep {
  signals: MeetingRoomSignal[];
  act?: 'join' | 'return';
}

const asView = (value: unknown): RoomView | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const { prompt, room, inRoom } = value as Partial<RoomView>;
  return {
    inRoom: inRoom === true,
    ...(prompt === 'join' || prompt === 'close' ? { prompt } : {}),
    ...(typeof room === 'string' ? { room: room.slice(0, 120) } : {}),
  };
};

/** Follows the receptionist between rooms, one look at a time. */
export function roomTracker() {
  const rooms = new Map<string, number>();
  let current = 0;
  let pending: { to: number; since: number; pressed: number; act: 'join' | 'return' } | undefined;
  const ordinal = (name: string): number => {
    let n = rooms.get(name);
    if (n === undefined) {
      n = rooms.size + 1;
      rooms.set(name, n);
    }
    return n;
  };
  const arrive = (room: number): RoomStep => {
    current = room;
    pending = undefined;
    return { signals: [{ kind: 'moved', room }] };
  };
  return {
    /** On the way to another room: the call controls may be gone for a moment. */
    moving: () => pending !== undefined,
    /** One look; `seen` is what `readRooms` returned, anything else counts as nothing shown. */
    step(seen: unknown, now: number): RoomStep {
      const view = asView(seen);
      // A look that showed nothing tells nothing; only time runs out.
      if (view === undefined) {
        if (pending === undefined || now - pending.since < ROOM_MOVE_MS) return { signals: [] };
        pending = undefined;
        return { signals: [{ kind: 'failed' }] };
      }
      if (pending !== undefined) {
        if (pending.to > 0 && view.inRoom && view.prompt !== 'join') return arrive(pending.to);
        if (pending.to === 0 && !view.inRoom && view.prompt === undefined) return arrive(0);
        if (now - pending.since >= ROOM_MOVE_MS) {
          pending = undefined;
          return { signals: [{ kind: 'failed' }] };
        }
        const still = (pending.act === 'join' && view.prompt === 'join') || pending.act === 'return';
        if (still && now - pending.pressed >= PRESS_AGAIN_MS) {
          pending.pressed = now;
          return { signals: [], act: pending.act };
        }
        return { signals: [] };
      }
      if (view.prompt === 'join') {
        pending = { to: ordinal(view.room ?? ''), since: now, pressed: now, act: 'join' };
        return { signals: [{ kind: 'moving' }], act: 'join' };
      }
      if (view.prompt === 'close' && current > 0) {
        pending = { to: 0, since: now, pressed: now, act: 'return' };
        return { signals: [{ kind: 'moving' }], act: 'return' };
      }
      // Moved without a prompt it saw: by the host, or by the rooms closing.
      if (view.inRoom && current === 0) {
        return { signals: [{ kind: 'moving' }, ...arrive(ordinal(view.room ?? '')).signals] };
      }
      if (!view.inRoom && current > 0) return { signals: [{ kind: 'moving' }, ...arrive(0).signals] };
      return { signals: [] };
    },
  };
}
