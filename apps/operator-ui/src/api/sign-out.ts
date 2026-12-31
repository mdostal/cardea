// Signing out revokes this browser's token on the server (`ui.sessions.revoke`) and then forgets it
// here. Pressing "Sign out" is the confirmation, so the exact confirmation text is sent back without
// asking again. The token is forgotten even when the revoke fails; the result says so, and the
// operator can revoke the session from the terminal with `cardea ui sessions revoke <id>`.
import type { OperationsClient } from './client';
import type { Door } from './door';
import type { BrowserSession, Session } from './session';

export type SignOutResult = { revoked: true } | { revoked: false; id: string | null };

function idOf(session: Session): string | null {
  const id = (session as Partial<BrowserSession>).id?.();
  return id ? id : null;
}

/** With `door`, the sign-in stands for every company of this address, and it ends in all of them. */
export async function signOut(client: OperationsClient, session: Session, door?: Door): Promise<SignOutResult> {
  const id = idOf(session);
  if (id === null) {
    session.clear();
    return { revoked: false, id: null };
  }
  try {
    if (door) await door.remove(id);
    else await client.call('ui.sessions.revoke', { id }, { confirm: async () => true });
    return { revoked: true };
  } catch {
    return { revoked: false, id };
  } finally {
    session.clear();
  }
}
