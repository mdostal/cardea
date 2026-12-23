// Which keys may be given after setup (PANT-2743): the carrier's, those of a numbers adapter or a
// phone channel. Without them no number is bought or bound and no call is answered, so a key left for
// later blocks calls and nothing else. The wizard offers "give it later" for these in every run (any
// other key only during setup, PANT-3163), and doctor says what a missing one blocks.
import type { AdapterDescriptor } from '@cardea/conversation';

/** True when a required key of `adapter` may be given after setup. */
export function keyMayWait(adapter: Pick<AdapterDescriptor<string>, 'id' | 'capability'>): boolean {
  return carrierKey(adapter) || adapter.capability === 'stt';
}

/**
 * True when `adapter` is part of the phone path itself: until its key is given nothing is bought or bound.
 * A listener's key (PANT-2932, the Deepgram key a Plivo line used to ask for itself) may wait too.
 */
export function carrierKey(adapter: Pick<AdapterDescriptor<string>, 'id' | 'capability'>): boolean {
  return (
    adapter.capability === 'numbers' || (adapter.capability === 'channel' && adapter.id.startsWith('channel.phone-'))
  );
}

/** True when an answers key (`<adapter id>.<field>`) is a key of a carrier: one whose absence stops calls. */
export function isCarrierKey(name: string): boolean {
  return name.startsWith('numbers.') || name.startsWith('channel.phone-');
}
