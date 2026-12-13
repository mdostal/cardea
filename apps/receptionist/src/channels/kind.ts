// Which kind of channel a descriptor creates (channels plan 4.2). The engine's descriptor has no
// kind, and an adapter's traits are only known once it is created, so a text channel's descriptor
// says so with one extra property the registry ignores: `channelKind: 'message'`. Anything without
// it is a live channel and is never connected through `channels`.
import type { AdapterDescriptor, ChannelKind } from '@cardea/conversation';

/** A descriptor of a text channel: one that `channels.connect` may connect. */
export type MessageChannelDescriptor<C extends string = string> = AdapterDescriptor<C> & {
  readonly channelKind: 'message';
};

/** The kind of channel `descriptor` creates; `live` unless it says `message`. */
export function channelKindOf(descriptor: AdapterDescriptor<string>): ChannelKind {
  return (descriptor as { channelKind?: unknown }).channelKind === 'message' ? 'message' : 'live';
}
