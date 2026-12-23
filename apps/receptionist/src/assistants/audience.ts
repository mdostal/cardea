// An inside role's audience, enforced against the lines and channels it answers on (PANT-3339, D108).
//
// A role whose audience is `inside` answers the team only. It is never given a public line: buying or binding a
// phone number for it, adding an existing number to it and widening one of its text channels to guests are all
// refused, and a role that has such a line or channel is not made inside until it is gone. Whatever reaches it
// anyway (a number bound before, a try-it page) is not verified as inside, so it reads only what a guest may hear.
import type { HomePath } from '../home/resolve.js';
import type { Audience } from '../knowledge/levels.js';
import type { RoleAudience } from './model.js';
import { readRole } from './store.js';

/** The audience of one role; a receptionist with nothing stored serves people outside. */
export async function roleAudienceOf(home: HomePath, role: string): Promise<RoleAudience> {
  return (await readRole(home, role))?.pairing.audience ?? 'outside';
}

/**
 * True when a conversation of a role with this audience, on a path with this audience, reads only what a guest may
 * hear. An inside role's call is verified as inside only on a path that only the operator talks to; every other path
 * (a public number, a guest channel, a try-it page) is walled like an outside persona.
 */
export function walledOutside(role: RoleAudience, path: Audience): boolean {
  return role === 'inside' && path !== 'operator_only';
}

/** Why a public line or a guest channel is refused for an inside role. */
export function insideRoleRefusal(role: string, what: string): string {
  return `${role} is an inside role: it answers the team only, so ${what} is refused. To serve guests, give it the outside audience with cardea roles assign ${role} --audience outside, or use an outside role.`;
}

/** The public lines and guest channels that keep a role from being made inside. */
export interface PublicReach {
  /** The role's own phone number, if one is set up. */
  number?: string;
  /** Its text channels that serve guests, by adapter id. */
  guestChannels: readonly string[];
}

/** Why making a role inside is refused while it can still be reached from outside; null when nothing reaches it. */
export function publicReachRefusal(role: string, reach: PublicReach): string | null {
  const reasons = [
    ...(reach.number === undefined ? [] : ['it has a phone number']),
    ...(reach.guestChannels.length === 0 ? [] : [`it serves guests on ${reach.guestChannels.join(', ')}`]),
  ];
  if (reasons.length === 0) return null;
  return `${role} cannot be made an inside role while ${reasons.join(' and ')}: an inside role answers the team only. Narrow those channels to operator_only with cardea channels audience and move the number to an outside role first.`;
}
