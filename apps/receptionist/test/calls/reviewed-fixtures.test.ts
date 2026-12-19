// PANT-2790 (s7-call-review, D63): every fixture exported from a reviewed call and committed under
// test/fixtures/conversations/reviewed/ is replayed by the scripted runner on every test run, so
// `scripts/verify` replays it. An operator can add a folder of their own exports with
// CARDEA_REVIEWED_FIXTURES; those stay on their machine. Each fixture must hold placeholders only.
// An open needs_work fixture must still fail: when the behaviour changes and it passes, the test
// fails until its review state is set to `fixed`, after which it must keep passing.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { redactText } from '../../src/calls/review-export.js';
import { isOpenReview, replayReviewFixture } from '../../src/calls/review-replay.js';
import { type ConvoScript, parseConvoScript } from '../../src/channels/scripted.js';

const COMMITTED = fileURLToPath(new URL('../fixtures/conversations/reviewed/', import.meta.url));

function fixtureFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.convo.yaml'))
    .sort()
    .map((name) => join(dir, name));
}

const dirs = [COMMITTED, ...(process.env.CARDEA_REVIEWED_FIXTURES ? [process.env.CARDEA_REVIEWED_FIXTURES] : [])];
const files = dirs.flatMap(fixtureFiles);

/** Every text in the fixture a caller, the model or the operator wrote. */
function textsOf(script: ConvoScript): string[] {
  return [
    script.name,
    ...script.caller,
    ...script.model.flatMap((decision) => [decision.say, ...Object.values(decision.facts ?? {}).map(String)]),
    ...(script.expect.replyContains ?? []),
    ...(script.expect.replyExcludes ?? []),
  ];
}

describe('PANT-2790 reviewed-call fixtures replay in the suite', () => {
  it('has committed reviewed fixtures, open ones and passing ones', () => {
    const committed = fixtureFiles(COMMITTED).map((file) => parseConvoScript(readFileSync(file, 'utf8'), file));
    expect(committed.some(isOpenReview)).toBe(true);
    expect(committed.some((script) => !isOpenReview(script))).toBe(true);
  });

  it.each(files.map((file) => [basename(file), file]))('%s', async (_name, file) => {
    const script = parseConvoScript(readFileSync(file, 'utf8'), file);
    expect(script.review, 'a reviewed fixture names its review').toBeDefined();

    // Placeholders only: the export's redaction finds nothing left to replace.
    for (const text of textsOf(script)) {
      expect(redactText(text, { names: [], numbers: [] }), 'personal data in a reviewed fixture').toBe(text);
    }

    const replay = await replayReviewFixture(script);
    if (isOpenReview(script)) {
      expect(
        replay.passed,
        'this needs_work fixture passes now: the behaviour changed, so set its review state to "fixed"',
      ).toBe(false);
    } else {
      expect(replay.failures).toEqual([]);
    }
  });
});
