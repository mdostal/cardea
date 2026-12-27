// Who answers, in words (PANT-3614). Who does a role has one home, the Assistants page; who answers a number has
// one, the number's card. Every other page says it in one line with these words and leads there with `rolesPath`.
import type { RolePairing } from '../api/operations';

/** The Assistants page, opened at one role when it is given. */
export const rolesPath = (role?: string) => (role ? `/roles?role=${encodeURIComponent(role)}` : '/roles');

/** "Ada", "Ada and Bo", "Ada, Bo and Cy". */
export function listOf(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The assistants that share a role's calls, by chance or a week each; empty when one answers. */
export function sharingOf(role: RolePairing): string[] {
  const sharing = role.pick === 'mix' && role.mix ? Object.keys(role.mix.weights) : [];
  return sharing.length < 2 ? [] : sharing;
}

/** Who does `role`, in words: one, several by chance, or several a week each. */
export function whoDoes(role: RolePairing, nameOf: (slug: string) => string): string {
  const sharing = sharingOf(role);
  if (sharing.length === 0) return `${nameOf(role.default_assistant)} answers`;
  const names = listOf(sharing.map(nameOf));
  return role.mix?.turn === 'week' ? `${names} take turns, a week each` : `${names} share the calls`;
}

/** The names alone, for a folded part: "Ada", or "Ada and Bo, a week each". */
export function whoNames(role: RolePairing, nameOf: (slug: string) => string): string {
  const sharing = sharingOf(role);
  if (sharing.length === 0) return nameOf(role.default_assistant);
  return `${listOf(sharing.map(nameOf))}${role.mix?.turn === 'week' ? ', a week each' : ''}`;
}
