// Which install answers (PANT-2886): two copies of one install must never both answer the same number. Three install
// settings, written here only and never by `cardea settings install set`:
//   where.moved     when `cardea where pack` stopped this install because it moves somewhere else; empty otherwise
//   numbers.held    the ids of receptionists restored from a copy: their phone numbers are left alone until a person
//                   says, with `cardea where answer`, that the other copy has stopped
//   where.keys      the names (never the values) of the keys an install that arrived here had where it came from
import type { HomePath } from '../home/resolve.js';
import type { AuditSurface } from '../log/audit.js';
import { MOVED_AWAY, openSystemStore, type SystemStore } from '../store/system-store.js';

export const MOVED_KEY = 'where.moved';
export const HELD_KEY = 'numbers.held';
export const ARRIVED_KEYS = 'where.keys';

type Stored = Readonly<Record<string, string>>;

/** When this install stopped answering because it moved somewhere else, or undefined while it answers. */
export const movedAway = (stored: Stored): string | undefined => stored[MOVED_KEY] || undefined;

/** The receptionist ids whose numbers this install leaves alone. */
export function heldNumbers(stored: Stored): ReadonlySet<string> {
  try {
    const ids = JSON.parse(stored[HELD_KEY] || '[]') as unknown;
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export const HELD_REASON =
  'This is a copy of an install that may still answer this number. When the other one has stopped, run cardea where answer.';
export const MOVED_REASON =
  'This install moved somewhere else and answers nothing here. To answer here again, run cardea where answer.';

/** Why the numbers of `receptionistId` may not be connected here, or undefined when they may. */
export function numbersRefusal(stored: Stored, receptionistId: string): string | undefined {
  if (movedAway(stored) !== undefined) return MOVED_REASON;
  return heldNumbers(stored).has(receptionistId) ? HELD_REASON : undefined;
}

/** Leaves the numbers of one more receptionist alone. */
export async function holdNumbers(system: SystemStore, receptionistId: string, surface?: AuditSurface): Promise<void> {
  const held = heldNumbers(await system.installSettings());
  await system.setInstallSetting(HELD_KEY, JSON.stringify([...new Set([...held, receptionistId])]), by(surface));
}

/** Stops this install answering: every receptionist is blocked as moved until `answerHere`. */
export async function parkInstall(home: HomePath, at: string, surface?: AuditSurface): Promise<void> {
  const system = await openSystemStore(home);
  try {
    // First, so a crash between the two writes leaves an install that does not answer.
    await system.setInstallSetting(MOVED_KEY, at, by(surface));
    for (const row of await system.listReceptionists()) {
      if (row.state === 'ready') await system.setReceptionistState(row.id, 'blocked', MOVED_AWAY);
    }
  } finally {
    await system.close();
  }
}

/** This install answers its numbers from now on; with `numbers` false, held numbers stay held. */
export async function answerHere(
  home: HomePath,
  surface?: AuditSurface,
  opts: { numbers: boolean } = { numbers: true },
): Promise<{ wasMoved: boolean; numbersReleased: number }> {
  const system = await openSystemStore(home);
  try {
    const stored = await system.installSettings();
    const wasMoved = movedAway(stored) !== undefined;
    const numbersReleased = opts.numbers ? heldNumbers(stored).size : 0;
    for (const row of await system.listReceptionists()) {
      if (row.state === 'blocked' && row.lastError === MOVED_AWAY) {
        await system.setReceptionistState(row.id, 'ready', null);
      }
    }
    if (numbersReleased > 0) await system.setInstallSetting(HELD_KEY, '[]', by(surface));
    if (wasMoved) await system.setInstallSetting(MOVED_KEY, '', by(surface));
    return { wasMoved, numbersReleased };
  } finally {
    await system.close();
  }
}

const by = (surface: AuditSurface | undefined) => (surface === undefined ? {} : { surface });

/** Stores the settings of an install that was unpacked here (lifecycle/install-pack.ts). */
export async function arriveSettings(
  home: HomePath,
  entries: readonly (readonly [string, string])[],
  surface?: AuditSurface,
): Promise<void> {
  const system = await openSystemStore(home);
  try {
    for (const [key, value] of entries) await system.setInstallSetting(key, value, by(surface));
  } finally {
    await system.close();
  }
}
