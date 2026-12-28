// How a person chooses an adapter (docs/adapters.md): the one command that does it, for `adapters list`
// and `adapters check`. Text channels and the adapters that only join meetings stand beside the phone
// channel, so each has its own command; every other adapter is the wizard's question for its capability.
import type { AdapterDescriptor } from '@cardea/conversation';
import { channelKindOf, isChannel } from '../channels/kind.js';
import { ROOM_SOUND_CAPABILITY } from '../contracts/room-sound.js';
import { joinsByLinkOnly } from '../meetings/joiners.js';
import { isSetupCapability } from '../wizard/steps/core.js';

/** The command that chooses an adapter for `capability`, or null where nobody chooses one (`secrets`). */
export function chooseCapabilityCommand(capability: string, slug = '<slug>'): string | null {
  if (capability === 'host') return 'cardea host quote';
  if (capability === 'storage') return 'cardea settings install set storage_adapter <adapter-id>';
  // Room sound has one adapter; what a person chooses is the sound itself.
  if (capability === ROOM_SOUND_CAPABILITY) return `cardea room_sound set ${slug} --choice <sound>`;
  return isSetupCapability(capability) ? `cardea settings wizard ${slug} ${capability}` : null;
}

/** The command that chooses this adapter for a receptionist, or null when it cannot be chosen. */
export function chooseAdapterCommand(adapter: AdapterDescriptor<string>): string | null {
  if (joinsByLinkOnly(adapter.id)) return `cardea meetings joiners add <slug> ${adapter.id}`;
  if (isChannel(adapter) && channelKindOf(adapter) === 'message') return `cardea channels connect <slug> ${adapter.id}`;
  return chooseCapabilityCommand(adapter.capability);
}
