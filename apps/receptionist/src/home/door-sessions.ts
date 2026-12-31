// Browser sessions the shared page opens for its devices (PANT-4908, D251). They are records of ui-sessions.json like
// any other browser's, never admin, for the whole install, with a mark that says where they came from. Trust rules:
// - a session has the number of its device for life; asked for again, it gets a new token and the old one stops;
// - it counts only while the key it was opened with is the one the install keeps (token.ts, `liveNow`);
// - a device a person removed on the company's own page gets none until it signs in anew, under a new number.
import { randomBytes } from 'node:crypto';
import { DOOR_DEVICE, DOOR_KEY, doorDigest, readDoorKey, writeDoorKey } from './door-key.js';
import type { HomePath } from './resolve.js';
import {
  changeUiSessions,
  UI_DEVICE_LABEL,
  UI_REMEMBER_MS,
  UI_SCOPES,
  type UiSession,
  type UiSessionRecord,
  uiSessionView,
  uiTokenHash,
} from './token.js';

/** The number of the session of `device`: the same digits, so the two are matched by eye in the record. */
export function doorSessionId(device: string): string {
  return `ui_${device.slice('dev_'.length)}`;
}

export type DoorSession = { token: string; session: UiSession } | 'device_removed' | 'not_joined' | 'taken';

/** Opens the session of `device`, or renews it with a new token. */
export function openDoorSession(
  home: HomePath,
  input: { device: string; label: string; receptionists: readonly string[] },
  now: Date = new Date(),
): DoorSession {
  if (!DOOR_DEVICE.test(input.device)) throw new Error('That is not a device number.');
  if (!UI_DEVICE_LABEL.test(input.label)) throw new Error('The device label must be 1 to 64 printable characters.');
  return changeUiSessions<DoorSession>(home, now, (sessions) => {
    const kept = readDoorKey(home);
    if (kept.digest === undefined) return { result: 'not_joined' };
    if (kept.removed.some(({ device }) => device === input.device)) return { result: 'device_removed' };
    const id = doorSessionId(input.device);
    const before = sessions.find((one) => one.id === id);
    // A browser that signed in here itself is never taken over.
    if (before !== undefined && before.via !== 'door') return { result: 'taken' };
    const token = randomBytes(32).toString('base64url');
    const record: UiSessionRecord = {
      ...before,
      id,
      tokenHash: uiTokenHash(token),
      scopes: [...UI_SCOPES],
      receptionists: [...input.receptionists],
      device: input.label,
      via: 'door',
      doorKey: kept.digest,
      createdAt: before?.createdAt ?? now.toISOString(),
      expiresAt: new Date(now.getTime() + UI_REMEMBER_MS).toISOString(),
    };
    return {
      sessions: [...sessions.filter((one) => one.id !== id), record],
      result: { token, session: uiSessionView(record) },
    };
  });
}

/** Ends the session of `device`; the session it had, or undefined when there was none. */
export function endDoorSession(home: HomePath, device: string, now: Date = new Date()): UiSession | undefined {
  const id = doorSessionId(device);
  return changeUiSessions(home, now, (sessions) => {
    const gone = sessions.find((one) => one.id === id && one.via === 'door');
    if (gone === undefined) return { result: undefined };
    return { sessions: sessions.filter((one) => one !== gone), result: uiSessionView(gone) };
  });
}

/** Lets the holder of `key` open sessions; a key kept before is replaced, which ends its sessions. */
export function storeDoorKey(home: HomePath, key: string, now: Date = new Date()): void {
  if (!DOOR_KEY.test(key)) throw new Error('The key of the shared page must be 32 random bytes in base64url.');
  changeUiSessions(home, now, () => {
    writeDoorKey(home, { ...readDoorKey(home), digest: doorDigest(key) }, now);
    return { result: undefined };
  });
}

/** Takes the key away and ends every session made with it; those sessions, or undefined when none was kept. */
export function dropDoorKey(home: HomePath, now: Date = new Date()): UiSession[] | undefined {
  return changeUiSessions<UiSession[] | undefined>(home, now, (sessions) => {
    const kept = readDoorKey(home);
    if (kept.digest === undefined) return { result: undefined };
    const ended = sessions.filter((one) => one.via === 'door');
    // First the key: should this stop in the middle, no session of the shared page counts any more.
    writeDoorKey(home, { ...kept, digest: undefined }, now);
    return { sessions: sessions.filter((one) => one.via !== 'door'), result: ended.map(uiSessionView) };
  });
}
