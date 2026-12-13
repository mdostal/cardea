// The registry half of the `channels` check (channels plan 4.2). The schema refuses the shape: more
// than eight entries, a repeated id, an unknown key. Whether an entry names a text channel this
// build has, with settings that adapter accepts, needs the registry, so it is checked here. A fault
// names the entry, never a value. It is not part of `settingsProblem`: one bad channel is reported
// by `status` and `doctor` and does not stop the receptionist (src/core/connected-channels.ts).
import type { Registry } from '@cardea/conversation';
import { channelKindOf, isChannel } from '../channels/kind.js';
import type { ChannelEntry, SettingsDocument } from './schema.js';

/** Why one connected channel cannot run with this build's registry, or undefined. */
export function channelProblem(entry: ChannelEntry, registry: Registry): string | undefined {
  const adapter = registry.get(entry.id);
  if (adapter === undefined) return `unknown adapter ${entry.id}`;
  if (!isChannel(adapter)) return `${entry.id} is not a channel adapter`;
  if (channelKindOf(adapter) !== 'message') {
    return `${entry.id} is a live channel; only text channels can be connected`;
  }
  if (!adapter.settingsSchema.safeParse(entry.settings).success) return `invalid settings for ${entry.id}`;
  return undefined;
}

/** The first connected channel of `document` that cannot run, as `channels: <reason>`, or undefined. */
export function channelsProblem(document: SettingsDocument, registry: Registry): string | undefined {
  for (const entry of document.channels ?? []) {
    const problem = channelProblem(entry, registry);
    if (problem !== undefined) return `channels: ${problem}`;
  }
  return undefined;
}
