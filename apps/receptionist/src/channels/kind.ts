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

/**
 * What a text channel is created with besides its scope and settings: the plain values the text
 * runner takes (channels plan 4.1). `src/channels/connected.ts` passes it as the third argument of
 * `create`, which the engine's descriptor type leaves out, so a descriptor that ignores it still fits.
 */
export interface ChannelContext {
  /** Who the channel serves, read live from settings: a change applies to the next message. */
  audience(): 'operator_only' | 'guests';
  /** The `text` limits as stored now, each value or its default. */
  limits(): {
    idle_minutes: number;
    messages_per_minute: number;
    sessions_per_contact_day: number;
    sessions_per_day: number;
  };
  clock: { now(): number };
  /** The contact a platform alias belongs to; the identity until contact links exist. */
  resolveContact(aliasId: string): string;
}
