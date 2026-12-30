// The channel adapters that join meetings (j3-meeting-join-contract, plan section 4.1). The adapter
// descriptor has no field for a channel's features and gets none: this list is the declaration, and
// `checkJoinerDeclaration` compares a created instance with it. A joiner story adds its adapter id
// here, on its own line, after merging `origin/dev`.
import type { ChannelFeature } from '@cardea/conversation';

/** Channel adapter ids whose instances join meetings. */
export const MEETING_JOINER_IDS: readonly string[] = Object.freeze([
  'channel.phone-twilio',
  'channel.phone-plivo',
  'channel.meet-browser',
  'channel.meet-hosted',
]);

/** The methods a meeting joiner instance has. */
export const JOINER_METHODS = ['canJoin', 'join', 'leave'] as const;

/** The parts of a created channel instance the check reads. */
interface JoinerInstanceShape {
  traits?: { features?: readonly ChannelFeature[] };
  [key: string]: unknown;
}

function hasFeature(instance: JoinerInstanceShape): boolean {
  const features = instance.traits?.features;
  return Array.isArray(features) && features.includes('can_join_meeting');
}

/**
 * Compares one created instance with the list: an adapter on the list declares `can_join_meeting`
 * and has `canJoin`, `join` and `leave`; an adapter off the list has neither. Returns one finding per
 * mismatch, each naming the adapter; an empty list means the declaration and the instance agree.
 */
export function checkJoinerDeclaration(
  adapterId: string,
  created: object,
  ids: readonly string[] = MEETING_JOINER_IDS,
): string[] {
  const instance = created as JoinerInstanceShape;
  const listed = ids.includes(adapterId);
  const feature = hasFeature(instance);
  const methods = JOINER_METHODS.filter((name) => typeof instance[name] === 'function');
  const findings: string[] = [];
  if (listed) {
    if (!feature) findings.push(`${adapterId}: on the joiner list but its instance lacks the feature can_join_meeting`);
    for (const name of JOINER_METHODS) {
      if (!methods.includes(name)) findings.push(`${adapterId}: on the joiner list but its instance has no ${name}`);
    }
  } else {
    if (feature) findings.push(`${adapterId}: declares can_join_meeting but is not on the joiner list`);
    if (methods.length > 0) {
      findings.push(`${adapterId}: has ${methods.join(', ')} but is not on the joiner list`);
    }
  }
  return findings;
}
