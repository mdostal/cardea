// Whose call it is (j3-dial-in-join). A settings change builds a new channel instance for the next
// request while the old one lets its calls end, and the carrier's requests of those calls reach the new
// one. The instances of one receptionist share this table: each names the calls it took or placed, and
// hands a request of another instance's call to that instance, which checks it itself.
//
// It also remembers the calls to meetings that are over, so that the carrier's last word about one gets
// a quiet answer from whichever instance is there by then.
import type { PublicRequest, PublicResponse, PublicSocket } from '../../../contracts/index.js';

/** The instance that took or placed a call. */
export interface CallOwner {
  http(pathSuffix: string, req: PublicRequest): Promise<PublicResponse>;
  /** Takes an already checked relay socket whose first frame named one of its calls. */
  relay(socket: PublicSocket, setupText: string, hand: (cb: (text: string) => void) => void): Promise<void>;
}

/** Keys are the carrier's call ids and Cardea's own leg ids; both are unguessable and never repeated. */
export interface CallOwners {
  claim(key: string, owner: CallOwner): void;
  release(key: string, owner: CallOwner): void;
  of(key: string): CallOwner | undefined;
  /** A leg to a meeting is over; `callSid` is the carrier's id of its call, where it had one. */
  ended(legId: string, callSid: string): void;
  /** Whether this leg is over and was this very call. */
  hasEnded(legId: string, callSid: string): boolean;
}

/** How many ended legs are remembered. */
const REMEMBERED_LEGS = 64;

export function createCallOwners(): CallOwners {
  const owners = new Map<string, CallOwner>();
  const over = new Map<string, string>();
  return {
    claim: (key, owner) => void owners.set(key, owner),
    release(key, owner) {
      if (owners.get(key) === owner) owners.delete(key);
    },
    of: (key) => owners.get(key),
    ended(legId, callSid) {
      over.set(legId, callSid);
      for (const oldest of over.keys()) {
        if (over.size <= REMEMBERED_LEGS) break;
        over.delete(oldest);
      }
    },
    hasEnded: (legId, callSid) => over.get(legId) === callSid,
  };
}
