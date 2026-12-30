// PANT-2790 (s7-call-review, D63) through the CLI: a conversation held with `cardea talk` on the stored
// receptionist is kept like a call, reviewed with `cardea calls review` and exported with
// `cardea calls review-export`. The exported fixture holds the caller lines and the replies to them,
// not the opening line the host says itself, and placeholders in place of the caller's details. A
// call reviewed as needs_work exports with the expectation the operator gives it and fails in the
// scripted runner as recorded; a model that does what the operator expected makes it pass. A call
// reviewed as good exports with its own outcome and a passing replay.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { REVIEW_REPLAY_TARGET, replayReviewFixture } from '../../src/calls/review-replay.js';
import { parseConvoScript, scriptedLlm } from '../../src/channels/scripted.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

/** The answers of a receptionist reached in the terminal only, as in stored-talk.test.ts. */
const TERMINAL_ONLY = {
  'reach.phone': false,
  'numbers.twilio.ACCOUNT_SID_FILE': undefined,
  'numbers.twilio.AUTH_TOKEN_FILE': undefined,
  'numbers.twilio.number_choice': undefined,
  'numbers.twilio.country': undefined,
  'numbers.twilio.area_code': undefined,
  'channel.phone-twilio.same_account_as_number': undefined,
  'phone.buy': undefined,
  'public_address.provider': undefined,
};

const CALLER = [
  'Hello, my name is Jordan Example.',
  'I am calling from Northwind Publishing.',
  'We have another phase of our current book design project, starting next month.',
];
const FACTS = { name: 'Jordan Example', company: 'Northwind Publishing' };
const ASKS: TurnDecision[] = [
  { say: 'Thank you, Jordan. Which company are you calling from?', action: null, facts: { name: FACTS.name } },
  { say: 'Thanks. What is the call about?', action: null, facts: FACTS },
];
/** The defect under review: a fit caller is not put through. */
const TOOK_MESSAGE: TurnDecision = {
  say: 'I cannot put you through right now, but I will take a message.',
  action: { type: 'take_message', message: { callerName: FACTS.name, reason: 'book design project' } },
  facts: { ...FACTS, reason: 'book design project' },
};
const FORWARDED: TurnDecision = {
  say: 'That sounds like a good fit. I will put you through.',
  action: { type: 'forward', targetId: 'operator' },
  facts: { ...FACTS, reason: 'book design project' },
};

async function talk(h: FakeInstall, file: string, model: TurnDecision[]): Promise<string> {
  const scriptFile = join(h.scratch, file);
  writeFileSync(scriptFile, JSON.stringify({ name: file, caller: CALLER, model, expect: { outcome: 'ended' } }));
  const before = await callIds(h);
  const run = await h.run(['talk', SLUG, '--script', scriptFile]);
  expect(run.err).toBe('');
  const added = (await callIds(h)).filter((id) => !before.includes(id));
  expect(added).toHaveLength(1);
  return added[0] as string;
}

async function callIds(h: FakeInstall): Promise<string[]> {
  return (JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as { id: string }[]).map(
    (call) => call.id,
  );
}

describe('PANT-2790 a call reviewed in the CLI becomes a regression fixture', () => {
  it('exports a needs_work call that fails until the behaviour changes, and a good call that passes', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile(TERMINAL_ONLY), '--json'])).err).toBe('');

    // needs_work: the fit caller was not put through.
    const bad = await talk(h, 'took-message.convo.yaml', [...ASKS, TOOK_MESSAGE]);
    const transcript = (await h.run(['calls', 'show', SLUG, bad, '--json'])).out;
    expect(transcript).toContain('Who am I speaking with'); // the host's own opening line is recorded
    await h.run(['calls', 'review', SLUG, bad, '--rating', 'needs_work', '--note', 'Should have forwarded.']);

    const unexpected = await h.run(['calls', 'review-export', SLUG, bad, '--json']);
    expect(unexpected.exitCode).toBe(1);
    expect(unexpected.err).toContain('expected outcome');

    const to = join(h.scratch, 'reviewed', 'fit-caller-not-put-through.convo.yaml');
    const exported = await h.run([
      'calls',
      'review-export',
      SLUG,
      bad,
      '--to',
      to,
      '--name',
      'fit caller is not put through',
      '--expect-outcome',
      'forwarded',
      '--reply-excludes',
      'cannot put you through',
      '--reply-excludes',
      'take a message',
      '--json',
    ]);
    expect(exported.err).toBe('');
    expect(JSON.parse(exported.out).replay).toEqual({
      met: false,
      failures: [
        'outcome was message_taken, expected forwarded',
        'forbidden text 1 was said',
        'forbidden text 2 was said',
      ],
    });

    const text = readFileSync(to, 'utf8');
    for (const personal of ['Jordan', 'Northwind']) expect(text).not.toContain(personal);
    const script = parseConvoScript(text, to);
    expect(script.expect).toEqual({
      outcome: 'forwarded',
      replyExcludes: ['cannot put you through', 'take a message'],
    });
    expect(script.review).toEqual({ rating: 'needs_work', state: 'open' });
    // One decision answers each caller line; the opening line is the host's, not a decision.
    expect(script.caller).toHaveLength(3);
    expect(script.model.map((decision) => decision.say)).toEqual([
      'Thank you, Riley. Which company are you calling from?',
      'Thanks. What is the call about?',
      'I cannot put you through right now, but I will take a message.',
    ]);

    // As recorded, the fixture fails; a model that puts the caller through makes the same fixture pass.
    expect((await replayReviewFixture(script)).met).toBe(false);
    const fixed = [
      ...(script.model.slice(0, 2) as TurnDecision[]),
      {
        say: 'That sounds like a good fit. I will put you through to the studio desk.',
        action: { type: 'forward', targetId: REVIEW_REPLAY_TARGET },
        facts: { name: 'Riley Sample', company: 'Example Organisation', reason: 'book design project' },
      } satisfies TurnDecision,
    ];
    expect(await replayReviewFixture(script, { llm: scriptedLlm(fixed) })).toEqual({ met: true, failures: [] });

    // good: the fit caller was put through; it exports with its own outcome and passes.
    const good = await talk(h, 'forwarded.convo.yaml', [...ASKS, FORWARDED]);
    await h.run(['calls', 'review', SLUG, good, '--rating', 'good', '--note', 'Right call.']);
    const goodExport = await h.run(['calls', 'review-export', SLUG, good, '--json']);
    expect(goodExport.err).toBe('');
    expect(JSON.parse(goodExport.out).replay).toEqual({ met: true, failures: [] });
    expect(parseConvoScript(JSON.parse(goodExport.out).fixture, 'preview').expect.outcome).toBe('forwarded');
  });
});
