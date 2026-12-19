// Replays a fixture exported from a reviewed call (PANT-2790, D63). An export replays here before it
// is returned, and the reviewed-call suite replays every committed one the same way, so both see the
// same receptionist: a placeholder studio with one forward target, `studio-desk`, on a fictional number.
// A `needs_work` fixture stays `open` while the replay still fails its corrected expectation; once the
// behaviour changes and it passes, it is marked `fixed` and must keep passing.
// By default the replay answers with the decisions recorded in the fixture, so it proves what the host,
// gate, guard and monitor do with them. With `llm`, a model answers the fixture's caller lines in their
// place (the reviewed-call suite's opt-in live replay), so a fix to the model or the prompt flips it too.
import type { LlmAdapter } from '@cardea/conversation';
import { type ConvoScript, checkConvoExpectations, runScriptedConversation } from '../channels/scripted.js';
import { parseScreeningConfig, type ScreeningSetup } from '../screening/index.js';

/** The forward target every exported fixture uses; a receptionist's own target ids stay on its machine. */
export const REVIEW_REPLAY_TARGET = 'studio-desk';

export function reviewReplayConfig(): ScreeningSetup {
  return parseScreeningConfig({
    receptionistName: 'Example Studio',
    operatorSegments: ['Small design agencies', 'Independent publishers'],
    fitCriteria: ['Has a project starting within three months'],
    questions: [
      { id: 'name', ask: 'May I have your name?', required: true },
      { id: 'company', ask: 'Which company are you with?', required: true },
      { id: 'reason', ask: 'What is the call about?', required: false },
    ],
    forwardTargets: [{ id: REVIEW_REPLAY_TARGET, label: 'Studio desk', e164: '+44 20 7946 0123' }],
  });
}

export interface ReviewReplay {
  /** True when the replay met the fixture's expectation. */
  met: boolean;
  /** What it got wrong, by position; never a caller's words. */
  failures: string[];
}

/** Whether a fixture is an open `needs_work` review: its replay is expected to fail until the fix lands. */
export function isOpenReview(script: ConvoScript): boolean {
  return script.review?.rating === 'needs_work' && script.review.state !== 'fixed';
}

/** Replays the fixture through the scripted runner and checks it against its own `expect`. */
export async function replayReviewFixture(script: ConvoScript, opts: { llm?: LlmAdapter } = {}): Promise<ReviewReplay> {
  let failures: string[];
  try {
    const run = await runScriptedConversation(script, {
      config: reviewReplayConfig(),
      ...(opts.llm !== undefined ? { llm: opts.llm } : {}),
    });
    failures = checkConvoExpectations(run);
  } catch {
    failures = ['the replay ended without an outcome'];
  }
  return { met: failures.length === 0, failures };
}
