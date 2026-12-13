// Forward targets for a live channel (s1-phone-twilio, D42). The model, the caller and the carrier's
// request can name a target only by id; the number behind an id is read here, from the operator's
// screening settings, at the moment of the dial. Nothing in this module takes a number as input.
import type { ForwardTargetResolver } from '../contracts/index.js';
import type { ScreeningSetup } from '../screening/index.js';

export type { ForwardTargetResolver };

/** A resolver over the receptionist's screening setup, read afresh on every call. */
export function forwardTargetsFrom(loadSetup: () => Promise<ScreeningSetup>): ForwardTargetResolver {
  return {
    async resolve(targetId) {
      if (typeof targetId !== 'string') return undefined;
      const setup = await loadSetup();
      const target = setup.forwardTargets.find((candidate) => candidate.id === targetId);
      return target === undefined
        ? undefined
        : Object.freeze({ id: target.id, label: target.label, e164: target.e164 });
    },
  };
}
