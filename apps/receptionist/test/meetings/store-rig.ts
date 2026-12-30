// A meeting store over a real receptionist file, and builders for invented invitations (J3-04 tests).
// Placeholder names, example domains, invented links and the fictional number range only.

import type { PolicyDay, PolicyDecision, PolicyInvitation } from '../../src/meetings/policy.js';
import { createMeetingStore, type MeetingOccurrence, type MeetingStore } from '../../src/meetings/store.js';
import {
  openReceptionistFile,
  type ReceptionistStore,
  ReceptionistStores,
} from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { addReceptionist, makeHome, onCleanup } from '../store/fixtures.js';

/** A weekday noon, far from a change of the clocks. */
export const NOON = Date.parse('2027-03-02T12:00:00.000Z');
export const MINUTE = 60_000;
export const at = (minutes: number): string => new Date(NOON + minutes * MINUTE).toISOString();

export const LINK = 'https://example.zoom.us/j/00000000000?pwd=MARKER-LINK-7f3a';
export const TRUSTED = 'host@example.com';

export function occurrence(change: Partial<MeetingOccurrence> = {}): MeetingOccurrence {
  return {
    origin: 'invitation',
    eventUid: 'event-0001@example.com',
    originalStart: at(30),
    sequence: 0,
    startsAt: at(30),
    endsAt: at(60),
    platform: 'zoom',
    target: { link: LINK },
    organiser: TRUSTED,
    title: 'Example planning',
    ...change,
  };
}

export const join = (): PolicyDecision => ({ act: 'join', reason: 'trusted_organiser' });
export const hold = (): PolicyDecision => ({ act: 'hold', reason: 'unknown_organiser' });

export const EMPTY_DAY: PolicyDay = { joins: 0, taken: [] };

export function invitation(change: Partial<PolicyInvitation> = {}): PolicyInvitation {
  return {
    organiser: TRUSTED,
    startsAt: NOON + 30 * MINUTE,
    endsAt: NOON + 60 * MINUTE,
    wayIn: 'usable',
    cancelled: false,
    ...change,
  };
}

export async function meetingStore(now: () => number = () => NOON): Promise<{
  db: ReceptionistStore;
  store: MeetingStore;
  home: HomePath;
  again(): Promise<ReceptionistStore>;
  another(name: string): Promise<ReceptionistStore>;
}> {
  const home = makeHome();
  const system = await openSystemStore(home);
  onCleanup(() => system.close());
  const { slug } = await addReceptionist(home, system, 'studio');
  const stores = new ReceptionistStores(home, system);
  onCleanup(() => stores.closeAll());
  const db = await stores.get(slug);
  return {
    db,
    store: createMeetingStore(db, now),
    home,
    /** The file of another receptionist of the same install. */
    another: async (name) => stores.get((await addReceptionist(home, system, name)).slug),
    /** Another connection to the same file, as a second process has. */
    async again() {
      const file = await openReceptionistFile(home, slug);
      onCleanup(() => file.close());
      return file.store;
    },
  };
}
