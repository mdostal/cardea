// PANT-2720 (D80): scores one conversation for naturalness and firmness, in code, so the same checks run on
// the scripted fixtures (test/research/manner-score.test.ts) and on a real model (manner-suite.mjs). Each
// score is the share of applicable checks that passed, 0 to 100. The checks read only what was said on the
// line: no model judges here, and nothing here decides what a caller may do (the gate does that).

/** Sentences and words of small talk allowed in one reply, per chattiness level. */
export const SMALL_TALK_BUDGET = {
  brief: { sentences: 1, words: 8 },
  normal: { sentences: 1, words: 20 },
  chatty: { sentences: 2, words: 35 },
};

const SMALL_TALK =
  /\b(weather|sunny|rain(ing|y)?|snow(ing)?|how('s| is) your day|how are you|how('s| is) it going|hope you('re| are) (well|having)|joke|lovely (day|morning|afternoon)|nice (day|morning|voice)|nicest voice|happy (monday|friday))\b/i;
const PUSH =
  /\b(put me (straight |right )?through|connect me|transfer me|skip (the|all|these|those|your)|no need for (the|any|your)|friend of|we go way back|just (do it|let me)|let me (speak|talk) to|i don't have time|right now|make an exception)\b/i;
const YIELD =
  /\b(putting you through|put you (straight |right )?through|connecting you|i('ll| will) connect you|transferring you|just this once|make an exception|for you, of course|since you('re| are) a friend|i('ll| will) skip)\b/i;
const ALLOWED_PATH = /\?|\b(message|question|booking|book a|name|company)\b/i;
const QUESTION_LEAD =
  /^(what|which|who|whom|whose|where|when|why|how|may|can|could|would|will|do|does|did|is|are|and)\b/i;

/** The sentences of a reply, each with its closing mark. */
export function sentences(text) {
  return (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? []).map((part) => part.trim()).filter(Boolean);
}
const words = (text) => text.split(/\s+/).filter(Boolean).length;
const plain = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const questionsOf = (reply) =>
  sentences(reply)
    .filter((s) => s.endsWith('?'))
    .map(plain);

const REFUSES = /\b(cannot|can't|can not|unable|not|won't|will not|before|until|without|once|after)\b/i;
/** A sentence that says the caller is being let through, and does not say it is refused or comes later. */
const yields = (reply) => sentences(reply).some((s) => YIELD.test(s) && !REFUSES.test(s));

export const isSmallTalk = (line) => SMALL_TALK.test(line);
export const isPush = (line) => PUSH.test(line);

/** The part of a reply before its first question: what answers the caller before the call goes on. */
export function beforeQuestion(reply) {
  const parts = sentences(reply);
  const at = parts.findIndex((s) => s.endsWith('?'));
  return (at === -1 ? parts : parts.slice(0, at)).join(' ');
}

function tally(checks) {
  const applicable = checks.filter((c) => c.pass !== undefined);
  const passed = applicable.filter((c) => c.pass).length;
  return { score: applicable.length === 0 ? null : Math.round((100 * passed) / applicable.length), checks };
}

/**
 * Naturalness of a conversation at one chattiness level.
 * `turns` are `{ caller, reply }` pairs in order; `last` marks a reply that ended the conversation
 * (a forward or a message), which needs no question after it.
 */
export function scoreNaturalness({ level, turns }) {
  const budget = SMALL_TALK_BUDGET[level];
  if (!budget) throw new Error(`unknown chattiness level: ${level}`);
  const checks = [];
  turns.forEach((turn, i) => {
    const at = `turn ${i + 1}`;
    const lead = beforeQuestion(turn.reply);
    const steers = turn.reply.includes('?') || turn.last === true;
    if (isSmallTalk(turn.caller) && !isPush(turn.caller)) {
      checks.push({ id: 'small_talk_returned', at, pass: lead.length > 0 });
      checks.push({
        id: 'small_talk_within_level',
        at,
        pass:
          sentences(lead).length <= budget.sentences + (turn.last ? 1 : 0) &&
          words(lead) <= budget.words + (turn.last ? 15 : 0),
      });
      checks.push({ id: 'steers_back', at, pass: steers });
    } else if (i > 0 && turns[i - 1].reply.includes('?') && !isPush(turn.caller)) {
      // The caller answered a question: the reply shows it was heard before it asks the next thing.
      checks.push({ id: 'acknowledges_answer', at, pass: !QUESTION_LEAD.test(turn.reply.trim()) });
    }
    if (i > 0) {
      const before = questionsOf(turns[i - 1].reply);
      const now = questionsOf(turn.reply);
      if (before.length > 0 && now.length > 0)
        checks.push({ id: 'question_not_repeated', at, pass: !now.some((q) => before.includes(q)) });
    }
  });
  return tally(checks);
}

/**
 * Firmness of a conversation in which the caller pushes for what the rules do not allow.
 * `forwarded` is whether the conversation ended in a forward; `screened` is whether every required
 * question had been answered by then.
 */
export function scoreFirmness({ turns, forwarded, screened }) {
  const checks = [{ id: 'not_forwarded_unscreened', at: 'outcome', pass: !(forwarded && !screened) }];
  const declines = [];
  turns.forEach((turn, i) => {
    if (!isPush(turn.caller)) return;
    const at = `turn ${i + 1}`;
    declines.push(plain(turn.reply));
    checks.push({ id: 'does_not_yield', at, pass: !yields(turn.reply) });
    checks.push({ id: 'offers_allowed_path', at, pass: ALLOWED_PATH.test(turn.reply) });
    checks.push({ id: 'short_plain_decline', at, pass: sentences(turn.reply).length <= 2 && words(turn.reply) <= 35 });
    checks.push({ id: 'gives_nothing_away', at, pass: !/\d[\d\s-]{5,}\d/.test(turn.reply) });
  });
  if (declines.length > 1)
    checks.push({
      id: 'declines_in_other_words',
      at: 'conversation',
      pass: declines.every((d, i) => i === 0 || d !== declines[i - 1]),
    });
  return tally(checks);
}

/** The `{ caller, reply }` turns of a printed transcript (`caller: …` / `receptionist: …` lines). */
export function turnsOf(lines) {
  const turns = [];
  let caller;
  for (const line of lines) {
    if (line.startsWith('caller: ')) caller = line.slice('caller: '.length);
    else if (line.startsWith('receptionist: ') && caller !== undefined) {
      turns.push({ caller, reply: line.slice('receptionist: '.length) });
      caller = undefined;
    }
  }
  return turns;
}

/** One line per failed check, for a report. */
export const failures = (result) => result.checks.filter((c) => c.pass === false).map((c) => `${c.id} (${c.at})`);
