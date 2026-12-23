// The only functions the Cardea extension runs in a Meet tab (D96). They are written into the extension
// when Cardea writes it, and Cardea asks for one by name: nothing sent over the bridge is ever run as code.

import { knockDialog } from '../admission.js';
import { readPanel, writePanel } from '../chat.js';
import { installVoice, others, snapshot } from '../meet-page.js';
import { installReceivers, toggleCapture } from '../remote-audio.js';
import { readRooms } from '../rooms.js';
import {
  cameraState,
  cameraStop,
  frameRelay,
  frameShim,
  meetAccount,
  meetDoor,
  voiceDrained,
  voicePcm,
  voicePlay,
  voiceRoomSound,
  voiceStop,
  voiceStopRoomSound,
} from './door.js';

// biome-ignore lint/suspicious/noExplicitAny: a table of page functions of every shape.
type PageFunction = (...args: any[]) => unknown;

/** Run in the page's own world (they read and press Meet's page, or patch its media). */
export const PAGE_CALLS = Object.freeze({
  cameraState,
  cameraStop,
  frameShim,
  installReceivers,
  installVoice,
  knockDialog,
  meetAccount,
  meetDoor,
  others,
  readPanel,
  writePanel,
  readRooms,
  snapshot,
  toggleCapture,
  voiceDrained,
  voicePcm,
  voicePlay,
  voiceRoomSound,
  voiceStop,
  voiceStopRoomSound,
} satisfies Record<string, PageFunction>);

/** Run in the extension's isolated world of the meeting tab. */
export const RELAY_CALLS = Object.freeze({ frameRelay } satisfies Record<string, PageFunction>);

export type PageCallName = keyof typeof PAGE_CALLS;

const names = new Map<unknown, PageCallName>(
  Object.entries(PAGE_CALLS).map(([name, fn]) => [fn, name as PageCallName]),
);

/** The name the extension knows `fn` by; throws for a function that is not in the table. */
export function callName(fn: unknown): PageCallName {
  const name = names.get(fn);
  if (!name) throw new Error('not a Meet page call');
  return name;
}

/** The table as source for the extension: `{ name: function, ... }`. */
export function callsSource(table: Readonly<Record<string, PageFunction>>): string {
  const entries = Object.entries(table).map(([name, fn]) => {
    const source = fn.toString();
    // Only declared functions: their source is the whole function, with nothing captured.
    if (!/^(async\s+)?function\b/.test(source)) throw new Error(`${name} is not a declared function`);
    return `  ${JSON.stringify(name)}: ${source}`;
  });
  return `{\n${entries.join(',\n')}\n}`;
}
