// Forward targets for a live channel (s1-phone-twilio, D42). The model, the caller and the carrier's
// request can name a target only by id; the number behind an id is read here, from the operator's
// screening settings, at the moment of the dial. Nothing in this module takes a number as input.
import type { ForwardTargetResolver, ResolvedTarget } from '../contracts/index.js';
import type { ForwardTarget, ScreeningSetup } from '../screening/index.js';

export type { ForwardTargetResolver };

/**
 * The setup with the operator's own phone filled in (PANT-3738, D141). A target may only say "my phone"; its number is
 * read each time, and while no phone is confirmed that target is left out, so nobody is put through to nothing.
 */
export async function withOwnPhone<T extends Pick<ScreeningSetup, 'forwardTargets'>>(
  setup: T,
  ownNumber: () => Promise<string | null>,
): Promise<T> {
  if (!setup.forwardTargets.some((target) => target.own)) return setup;
  const number = await ownNumber();
  return {
    ...setup,
    forwardTargets: setup.forwardTargets.flatMap((target): ForwardTarget[] =>
      !target.own ? [target] : number === null ? [] : [{ ...target, e164: number }],
    ),
  };
}

const resolved = (target: ForwardTarget | undefined): ResolvedTarget | undefined =>
  target?.e164 === undefined ? undefined : Object.freeze({ id: target.id, label: target.label, e164: target.e164 });

/** A resolver over the receptionist's screening setup, read afresh on every call. */
export function forwardTargetsFrom(loadSetup: () => Promise<ScreeningSetup>): ForwardTargetResolver {
  return {
    async resolve(targetId) {
      if (typeof targetId !== 'string') return undefined;
      return resolved((await loadSetup()).forwardTargets.find((candidate) => candidate.id === targetId));
    },
    async after(tried) {
      return resolved((await loadSetup()).forwardTargets.find((candidate) => !tried.includes(candidate.id)));
    },
  };
}
