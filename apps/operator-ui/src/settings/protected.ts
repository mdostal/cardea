// Which settings are in the approval-required class (D41): changing one over the API only creates a
// pending approval, which a person decides. The rule is by setting name and group, never by a
// capability or adapter: the level and whether it may respond, the recording defaults, the fixed
// conversation rules and safety limits, every adapter choice and every install setting. `type` is in
// the class too, because choosing a type sets the level.
import { THINKING_SETTINGS } from '../thinking/keys';

export const PROTECTED_NOTE = 'takes effect only after you approve it';

const PROTECTED_SETTINGS = new Set<string>([
  ...THINKING_SETTINGS,
  'knowledge.levels',
  'type',
  'level',
  'handover.through',
  'handover.ring_seconds',
  'handover.unanswered',
  'response_rules.may_respond',
]);
const PROTECTED_GROUPS = new Set(['recording', 'rules', 'safety', 'adapters']);

/** The group a setting is shown in: the part of its name before the first dot. */
export function groupOf(setting: string): string {
  const dot = setting.indexOf('.');
  return dot === -1 ? 'receptionist' : setting.slice(0, dot);
}

/** Whether changing this receptionist setting waits for approval. */
export function isProtected(setting: string): boolean {
  return PROTECTED_SETTINGS.has(setting) || PROTECTED_GROUPS.has(groupOf(setting));
}
