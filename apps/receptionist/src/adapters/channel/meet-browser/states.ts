// What the bot says about a join, as the contract's words (J3.95). Its text is matched against fixed
// patterns and dropped: a result carries an enum and nothing else. First match wins.
//
// joinly 0.5.4 tells a link or passcode it cannot use apart from everything else, and says "Failed to
// perform 'join'." for the rest. The patterns for a refusal are for what it may say of one: until it
// does, a host who does not let the receptionist in shows as a wait that runs out.
import type { JoinFailure, JoinRefusal, JoinResult } from '../../../contracts/index.js';

const refused = (reason: JoinRefusal): JoinResult => ({ state: 'refused', reason });
const failed = (reason: JoinFailure): JoinResult => ({ state: 'failed', reason });

const SAID: readonly (readonly [RegExp, JoinResult])[] = [
  [
    /no supported platform|passcode|(?:link|url|meeting) (?:is )?(?:invalid|not found)|invalid meeting/i,
    failed('bad_target'),
  ],
  [/sign(?:ed)?[ -]?in|log(?:ged)?[ -]?in/i, refused('sign_in_required')],
  [/denied|declined|not (?:been )?(?:admitted|let in|allowed)/i, refused('not_admitted')],
  [/\blocked\b/i, refused('locked')],
];

/** The result a refusal names, or undefined when the text says nothing known. */
export function knownResult(text: string): JoinResult | undefined {
  return SAID.find(([pattern]) => pattern.test(text))?.[1];
}
