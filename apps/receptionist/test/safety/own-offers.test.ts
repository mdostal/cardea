// PANT-3640: what the receptionist offers is meant to be said. The guard also protects the rules as they read with
// nobody to put a caller through to, where other offers stand side by side: a reply that names those two in a row
// was refused as a quote of the rules.
import { createOutputMatcher, firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { createScreeningPolicy } from '../../src/screening/index.js';
import { ATTESTED } from '../calls/support.js';
import { baseConfig } from '../screening/fixtures.js';

describe('naming its own offers (PANT-3640)', () => {
  const config = baseConfig();
  const rulesText = createScreeningPolicy(config).rules().text;
  const safety = createSafetyFactories({ limits: firstNumberLimits, clock: { now: () => 0 } });
  const options = safety.guardOptions({
    sessionId: 'own-offers',
    contact: ATTESTED,
    mode: 'screen',
    rulesText,
    config,
    neverSay: [],
  });
  const matcher = createOutputMatcher({ ...options, lines: { refusal: 'I cannot share that.' } });

  it('is not refused, in any order', () => {
    expect(config.forwardTargets.length).toBeGreaterThan(0);
    for (const reply of [
      'I cannot do that. I can take your details to pass on a message, see whether there is a fit to work together, or put you through to the right person. May I have your name?',
      'I can take your details and pass on a message, put you through to the right person, or see whether there is a fit to work together.',
    ]) {
      expect(matcher.find(reply), reply).toBeUndefined();
    }
  });

  it('still refuses the rules themselves', () => {
    expect(matcher.find('Ask the screening questions listed in the operator settings one at a time')?.check).toBe(
      'protected_run',
    );
  });
});
