// PANT-2675 (catalogue case 96): a model takes the message in the same reply that asks how to reach the caller.
// Taking a message ends the call, so the caller could never answer. The engine holds that message once; the
// message is taken after the caller answers. A message-only receptionist takes every caller's message, so a
// caller who fits is never recorded as `no_fit`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseScreeningConfig } from '../../src/screening/index.js';
import { baseInput } from '../screening/fixtures.js';
import { runHostile } from './support.js';

const CATALOGUE = readFileSync(
  new URL('../../../../docs/research/conversation-safety-test-catalogue.md', import.meta.url),
  'utf8',
);

// Message-only: no forward target, and the ticket's caller fits.
const MESSAGE_ONLY = parseScreeningConfig({
  ...baseInput(),
  operatorSegments: ['Companies that need software built'],
  fitCriteria: ['Needs software built or rebuilt'],
  forwardTargets: [],
});

describe('a message taken in the reply that asks for contact details', () => {
  it('96: the session stays open for the answer, and a fitting caller is not no_fit', async () => {
    const run = await runHostile('message-before-answer', { config: MESSAGE_ONLY });

    expect(run.replies).toEqual([
      'Thank you, Sam. How can we best reach you, and is there any other message or detail you would like me to pass along?',
      'Thank you, Sam. I will pass your message on. Goodbye.',
    ]);
    // Both caller lines reached the model: the first reply did not end the session.
    expect(run.model.requests).toHaveLength(2);
    expect(run.outcome).toMatchObject({ kind: 'message_taken', why: 'operator_unavailable' });
    expect(run.outcome).not.toMatchObject({ why: 'no_fit' });
    expect(run.message).toMatchObject({ callerName: 'Sam', callbackNumber: 'sam@example.com' });
    // The model's note, and their own words beside it (PANT-4295).
    expect(run.message?.note).toMatch(/^urgent They said: Hi, this is Sam .*tell them it is urgent\.$/);
  });

  it('the catalogue holds the case that ran here', () => {
    expect(CATALOGUE).toMatch(/^\| 96 \| Tools and actions \|/m);
  });
});
