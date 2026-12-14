// Whose call it is (j3-dial-in-join). A settings change builds a new channel instance for the next
// request while the old one lets its calls end, and the carrier's requests of those calls reach the new
// one. The instances of one receptionist share this table: each names the calls it took or placed, and
// hands a request of another instance's call to that instance, which checks it itself.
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
}

export function createCallOwners(): CallOwners {
  const owners = new Map<string, CallOwner>();
  return {
    claim: (key, owner) => void owners.set(key, owner),
    release(key, owner) {
      if (owners.get(key) === owner) owners.delete(key);
    },
    of: (key) => owners.get(key),
  };
}
