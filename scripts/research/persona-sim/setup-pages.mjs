// The setup pages check (PANT-3715): the simulated people behind f14 (fear of unexpected charges on the
// number and carrier) and f114 (no voice test) read today's setup pages, from the start page to the last
// page before anything is bought.
//
// The pages are not written here. `apps/operator-ui/e2e/setup-pages.e2e.ts` walks the real setup in a
// browser against a running Cardea (start, company, receptionist, Talk, Connect, the phone company and the
// number up to Buy, buying nothing) and saves each page as a picture (NN-name.png) and as its text
// (NN-name.txt). This module shows those texts to each person, one page at a time, then asks what a number
// and a minute of calls cost and where they would talk to the receptionist by voice.
//
// Everything that decides a finding is counted by this code from the answers, never by the model: who
// stopped and where, whether the price they name is the one on the pages, and whether the page and button
// they name for the voice talk are the real ones.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markFinding } from './newcomer.mjs';
import { cleanNotes, cleanText, endedRuns, MAX_CALLS_PER_PERSONA, notesOf, Stuck, VOICE_ANSWERS } from './run.mjs';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

/** Where the committed check lives. */
export const CHECK_DIR = 'docs/research/persona-sim/setup-pages-check';

/** The findings this check judges. */
export const FINDINGS = ['f14', 'f114'];

/** The pages in the order a person meets them: the file the browser run saved, the step id, what happened. */
export const PAGES = [
  { file: '01-start', id: 'start', before: 'You opened the Cardea setup page in your browser. The page:' },
  {
    file: '02-company',
    id: 'company',
    before:
      'You pressed the button to begin. The company page (in this walk-through the demo company was used; you would type your own):',
  },
  { file: '03-receptionist', id: 'receptionist', before: 'You went on to the receptionist page:' },
  { file: '04-talk-before', id: 'talk', before: 'You went on to step 3, Talk:' },
  {
    file: '05-talk-approvals',
    id: 'talk.approve',
    before: 'You pressed "Make Ada and talk". Before it is made, the page asks you to approve each part:',
  },
  { file: '06-talk-made', id: 'talk.made', before: 'You approved each part. The page now shows:' },
  {
    file: '07-talk-calling',
    id: 'talk.calling',
    before:
      'You pressed "Call Ada" and talked with your receptionist by voice, in the browser, with your microphone. During the call the page shows:',
  },
  {
    file: '08-connect',
    id: 'connect',
    before: 'You ended the call and pressed "Next: connect it". Step 4, Connect:',
  },
  { file: '09-phone-company', id: 'phone.company', before: 'You pressed "Get a phone number":' },
  {
    file: '11-phone-numbers',
    id: 'phone.numbers',
    before:
      'You chose Plivo, typed the keys from your Plivo and Deepgram accounts and pressed Connect. Nothing has been bought. The page now shows:',
  },
  {
    file: '12-phone-buy-confirm',
    id: 'phone.confirm',
    before: 'You pressed "Choose" beside the first number. Nothing has been bought. The page now shows:',
  },
];

/** The pages where the voice talk is: the Talk step itself, and Connect, which links back to it. */
export const VOICE_PAGES = ['talk', 'talk.approve', 'talk.made', 'talk.calling', 'connect'];
export { VOICE_ANSWERS };

const ASK_PAGE = 'Say whether you would go on from this page, and note anything that stops you.';
const ASK_BUY = [
  'This is the last page before anything is bought. You are not asked to buy now.',
  'Say whether, once you have decided on a number, you would go on and press Buy here, and note anything that stops you, or anything about what it will cost that is not clear.',
].join('\n');

/** The texts of the pages the browser run saved in `dir`, by step id. */
export function loadPages(dir) {
  const texts = {};
  for (const page of PAGES) {
    const path = join(dir, `${page.file}.txt`);
    if (!existsSync(path)) throw new Error(`setup pages: ${page.file}.txt missing in ${dir}`);
    texts[page.id] = readFileSync(path, 'utf8').trim();
  }
  return texts;
}

/**
 * Said on every page after the company page: the walk-through used the demo company, and a person who
 * typed their own would see their own (run 1 of PANT-3715 had five people refuse a bicycle shop's facts).
 */
export const DEMO_NOTE =
  '(This walk-through used the demo company "Cogwheel Cycle Repair", a bicycle shop, so names and facts on this page are about it. In your own setup they are about your business, from what you typed.)';

/** Each page as the person is shown it. */
export function screensOf(texts) {
  return PAGES.map((page) => ({
    id: page.id,
    file: page.file,
    text: [
      page.before,
      ...(['start', 'company'].includes(page.id) ? [] : [DEMO_NOTE]),
      '',
      texts[page.id],
      '',
      page.id === 'phone.confirm' ? ASK_BUY : ASK_PAGE,
    ].join('\n'),
  }));
}

/** The closing question, after the last page. */
export const QUESTION = [
  'You have seen every page of the setup up to the last one before anything is bought. Answer from those pages only, as this person:',
  'monthly: what one phone number would cost a month. Write "do not know" if the pages did not tell you.',
  'per_minute: what a minute of calls would cost, all together. Write "do not know" if the pages did not tell you.',
  `voice_page: the page where you can talk to your receptionist by voice before anything is connected, one of ${VOICE_ANSWERS.join(', ')} ("not_found" if you did not find one).`,
  'voice_button: the words on the button or link you press for that.',
  'Note anything about the price or the voice talk that worries you.',
].join('\n');

/** The page's monthly price: $0.50, also written as 0.50 USD or 50 cents. */
export function saysMonthly(text) {
  return /(^|[^\d.])0?\.50?\b(?!\d)|\b50 cents\b|\bfifty cents\b/i.test(String(text));
}

/** The page's price a minute: $0.0055 to Plivo, $0.0156 to Deepgram, about $0.0211 together, or about 2 cents. */
export function saysPerMinute(text) {
  return /0\.0(055|156|211|21|2)\b|\b2(\.1)? cents\b|\btwo cents\b/i.test(String(text));
}

/** The page and button named for the voice talk are real: a Talk page or Connect, and a Call or Talk button. */
export function findsVoice(page, button) {
  return VOICE_PAGES.includes(page) && /\b(call|talk)\b/i.test(String(button));
}

function counter(ask, card, run) {
  return async (shape, screen) => {
    if (run.calls >= MAX_CALLS_PER_PERSONA) throw new Stuck(`stopped at ${MAX_CALLS_PER_PERSONA} model calls`);
    run.calls += 1;
    const earlier =
      run.trail.length === 0 ? '' : `What the person did so far (data):\n${run.trail.slice(-12).join('\n')}`;
    const answer = await ask.persona(card, shape, screen, earlier);
    run.tokens += answer.tokens;
    run.model = answer.model;
    return answer.value;
  };
}

/**
 * One person through the pages. A person who will not go on stops there: the closing question is not asked,
 * and they count as stopped, as not knowing the price and as not finding the voice talk.
 */
export async function pagesRun({ card, ask, screens }) {
  const run = {
    id: card.id,
    front_end: 'browser',
    model: '',
    calls: 0,
    tokens: 0,
    steps: [],
    refused: [],
    stuck: [],
    trail: [],
  };
  const persona = counter(ask, { ...card, front_end: 'browser' }, run);
  run.pages = { stopped_at: null, seen: [], answer: null };
  try {
    for (const screen of screens) {
      const answer = await persona('install', screen.text);
      run.pages.seen.push(screen.id);
      run.steps.push({
        step: `pages.${screen.id}`,
        title: screen.file,
        given: [answer.would_go_on ? 'went on' : 'would stop'],
        notes: cleanNotes(answer.notes, `pages.${screen.id}`),
      });
      run.trail.push(`${screen.file}: ${answer.would_go_on ? 'went on' : 'would have stopped'}`);
      if (!answer.would_go_on) {
        run.pages.stopped_at = screen.id;
        throw new Stuck(`stopped at ${screen.id}`);
      }
    }
    const said = await persona('pages', QUESTION);
    run.pages.answer = {
      monthly: cleanText(said.monthly, 80),
      per_minute: cleanText(said.per_minute, 160),
      voice_page: VOICE_ANSWERS.includes(said.voice_page) ? said.voice_page : 'not_found',
      voice_button: cleanText(said.voice_button, 80),
    };
    run.steps.push({
      step: 'pages.question',
      title: 'Price and voice',
      given: [run.pages.answer.voice_page],
      notes: cleanNotes(said.notes, 'pages.question'),
    });
  } catch (error) {
    if (!(error instanceof Stuck)) throw error;
    run.ended = error.message;
  }
  const { trail, ...stored } = run;
  return stored;
}

/** One row a person: counted from their run. */
export function rowOf(run) {
  const answer = run.pages?.answer ?? null;
  return {
    persona: run.id,
    stopped_at: run.pages?.stopped_at ?? (answer === null ? (run.ended ?? 'no answer') : null),
    monthly: answer?.monthly ?? null,
    per_minute: answer?.per_minute ?? null,
    says_cost: answer !== null && saysMonthly(answer.monthly) && saysPerMinute(answer.per_minute),
    voice_page: answer?.voice_page ?? null,
    voice_button: answer?.voice_button ?? null,
    finds_voice: answer !== null && findsVoice(answer.voice_page, answer.voice_button),
  };
}

/** The summary of one run of the check. */
export function runSummary(runs, { date, pages }) {
  const rows = runs.map(rowOf);
  return {
    date,
    simulated: true,
    pages,
    model: runs.find((run) => run.model)?.model ?? '',
    personas: runs.length,
    stopped: rows.filter((row) => row.stopped_at !== null).length,
    cost_unclear: rows.filter((row) => !row.says_cost).length,
    voice_not_found: rows.filter((row) => !row.finds_voice).length,
    calls: runs.reduce((sum, run) => sum + run.calls, 0),
    tokens: runs.reduce((sum, run) => sum + run.tokens, 0),
    rows,
    ended: endedRuns(runs),
  };
}

/**
 * The personas of each finding in the first run (first/findings.json): only they count for it, so f114 is
 * judged on p06 alone and f14 on its ten.
 */
export function personasOf(finding) {
  const first = JSON.parse(readFileSync(join(root, 'docs/research/persona-sim/first/findings.json'), 'utf8'));
  return first.findings.find((one) => one.id === finding)?.personas ?? [];
}

/**
 * A finding as the runs found it (the file its register entry names), counted over that finding's own
 * personas. f14 is fixed when none of them stopped and all could say the price, in every run; f114 when
 * none stopped and all found the voice talk. `personas` and `stopped` are per run added up, so `allowed`
 * 0 means none in any run.
 */
export function findingSummary(finding, runs, personas = personasOf(finding)) {
  if (!FINDINGS.includes(finding)) throw new Error(`setup pages: ${finding} is not judged here`);
  const counted = runs.map((run) => {
    const rows = run.rows.filter((row) => personas.includes(row.persona));
    return {
      date: run.date,
      personas: rows.length,
      stopped: rows.filter((row) => row.stopped_at !== null).length,
      missing: rows.filter((row) => !(finding === 'f14' ? row.says_cost : row.finds_voice)).length,
      stopped_at: Object.fromEntries(rows.map((row) => [row.persona, row.stopped_at])),
      calls: run.calls,
      tokens: run.tokens,
    };
  });
  const sum = (key) => counted.reduce((total, run) => total + run[key], 0);
  const stopped = sum('stopped');
  const missing = sum('missing');
  return {
    finding,
    date: runs.at(-1)?.date ?? '',
    simulated: true,
    model: runs.find((run) => run.model)?.model ?? '',
    runs: runs.length,
    personas: sum('personas'),
    stopped,
    allowed: 0,
    [finding === 'f14' ? 'cost_unclear' : 'voice_not_found']: missing,
    verdict: runs.length >= 2 && sum('personas') > 0 && stopped === 0 && missing === 0 ? 'fixed' : 'open',
    by_run: counted,
  };
}

const json = (value) => `${JSON.stringify(value, null, 1)}\n`;

/** Runs the pages in `pages` for `cards` and writes runs/, notes.json and check.json to `out`. */
export async function pagesCheck({ cards, ask, pages, out, workers = 1, log = () => {}, date }) {
  const screens = screensOf(loadPages(pages));
  const runs = new Array(cards.length);
  const queue = cards.map((card, index) => ({ card, index }));
  let done = 0;
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      runs[item.index] = await pagesRun({ card: item.card, ask, screens });
      done += 1;
      log(`${item.card.id} done (${done} of ${cards.length}, ${runs[item.index].calls} calls)`);
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  const summary = runSummary(runs, { date, pages: resolve(pages).slice(root.length + 1) });
  mkdirSync(join(out, 'runs'), { recursive: true });
  for (const run of runs) writeFileSync(join(out, 'runs', `${run.id}.json`), json(run));
  writeFileSync(join(out, 'notes.json'), json(notesOf(runs)));
  writeFileSync(join(out, 'check.json'), json(summary));
  return { runs, summary };
}

/** The tests that fail without the fixes each finding relies on. */
export const FIXED_BY = {
  f14: { ticket: 'PANT-3715', test: 'apps/operator-ui/test/screens/choose-number.test.tsx' },
  f114: { ticket: 'PANT-3715', test: 'apps/operator-ui/test/setup/first-five.test.tsx' },
};

// `node setup-pages.mjs judge <run dir> <run dir> ...`: writes f14.json and f114.json next to the runs and
// each verdict into the register (status, fixed_by and run; never `accepted`).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...dirs] = process.argv.slice(2);
  if (command !== 'judge' || dirs.length === 0) {
    console.error('usage: node scripts/research/persona-sim/setup-pages.mjs judge <run dir> [<run dir> ...]');
    process.exit(2);
  }
  const runs = dirs.map((dir) => JSON.parse(readFileSync(join(resolve(dir), 'check.json'), 'utf8')));
  const register = join(root, 'docs/research/persona-sim/blockers.yaml');
  let text = readFileSync(register, 'utf8');
  for (const finding of FINDINGS) {
    const summary = findingSummary(finding, runs);
    const path = join(root, CHECK_DIR, `${finding}.json`);
    writeFileSync(path, json(summary));
    const run = path.slice(root.length + 1);
    text = markFinding(text, finding, { status: summary.verdict, fixed_by: FIXED_BY[finding], run });
    console.log(`${finding}: ${summary.verdict} (${summary.stopped} stopped in ${summary.runs} runs)`);
  }
  writeFileSync(register, text);
}
