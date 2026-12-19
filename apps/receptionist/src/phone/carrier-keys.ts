// Which keys may be given after setup (PANT-2743): the carrier's, those of a numbers adapter or a
// phone channel. Without them no number is bought or bound and no call is answered, so a key left for
// later blocks calls and nothing else. The wizard offers "give it later" for these only, and doctor
// says what a missing one blocks.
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
