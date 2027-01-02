#!/usr/bin/env node
// story-status (PANT-2783): the `.pHive` record says what is done and how it was proven.
// Run by scripts/docs-check.mjs (npm run docs-check, in scripts/verify); also runs on its own:
//
//   node scripts/story-status.mjs [repository-root]
//
// It fails when
// - an epic says done while one of its stories is not done (or dropped), or an epic says planned
//   while a story is done;
// - a story whose ticket has merged still says pending, in_progress or in_review. One exception: a story
//   that is built but waits for a live check says `status: in_review` and `waits_for: <id>`, the id of
//   a check in docs/live-checks.yaml that names the story's ticket and was not run yet. Each such story
//   is printed. Once the check has passed the story has to say done, and it cannot say done before. A
//   check that failed is no longer waited for: repair it and set the check back to not_run;
// - a merged ticket has no story file (`ticket: PANT-<n>`) and is not listed in `.pHive/tickets.yaml`
//   as a ticket that adds no behaviour of its own (an epic, a plan, a decision, a study, a fix, a test
//   or a chore);
// - a done story names no proving test under `proof:`, or names a test file (under `proof:` or
//   anywhere in the story) that does not exist. A proof that lives in the cardea-ops repository, where
//   the operations tooling moved in 0.1.2 (D259), is written `cardea-ops:<path>`. This check cannot see
//   that repository and takes such a name as written;
// - a dropped story gives no reason.
// A merged ticket is one whose branch was merged by a pull request ("Merge pull request #n from
// owner/pant-<n>-...") or that a commit on HEAD names in its scope ("feat(PANT-<n>): ..."). The
// ticket of the checked-out branch (`pant-<n>-...`) counts as well, so a pull request that adds a
// feature without its story fails its own gate instead of turning dev red once it merges.

import { spawnSync } from 'node:child_process';
import { existsSync, globSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { LEDGER_FILE as LIVE_CHECKS_FILE, loadLedger as loadLiveChecks } from './live-checks.mjs';

export const EPICS_DIR = '.pHive/epics';
export const LEDGER_FILE = '.pHive/tickets.yaml';
/** Which tickets each live check of docs/live-checks.yaml belongs to. */
export const CHECK_TICKETS_FILE = '.pHive/live-check-tickets.yaml';

export const STORY_STATUSES = ['pending', 'in_progress', 'in_review', 'done', 'dropped'];
export const EPIC_STATUSES = ['in_planning', 'planned', 'in_progress', 'done'];
/** Kinds of merged ticket that need no story file: none of them adds behaviour of its own. */
export const LEDGER_KINDS = ['epic', 'plan', 'decision', 'study', 'fix', 'test', 'chore'];

const FINISHED = new Set(['done', 'dropped']);
const TICKET = /^PANT-\d+$/;

/** Marks a path in the cardea-ops repository, which this check cannot see. */
export const OPS_PREFIX = 'cardea-ops:';

/**
 * Test file names in `text`: paths or bare names ending in `.test.ts` and the like. Names written
 * `cardea-ops:<path>` are left out: they are in the other repository.
 */
export function testNames(text) {
  text = text.replace(/cardea-ops:[\w@./-]+/g, ' ');
  return [
    ...new Set(text.match(/(?<![\w@./*-])(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:test|spec)\.(?:tsx?|mts|mjs)\b/g) ?? []),
  ];
}

/** Every test file under `root`, relative and with forward slashes. */
function testFiles(root) {
  return globSync('**/*.{test,spec}.{ts,tsx,mts,mjs}', {
    cwd: root,
    exclude: (name) => name === 'node_modules' || name === 'dist' || name === '.git',
  }).map((file) => file.split('\\').join('/'));
}

/** True when `name` is a test file of the checkout: the path itself, or the tail of one. */
export function resolvesTest(name, files) {
  return files.some((file) => file === name || file.endsWith(`/${name}`));
}

/** Ticket ids merged into HEAD of the git repository at `root`; undefined when `root` is not the top of one. */
export function mergedTickets(root) {
  const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(root)) return undefined;
  const log = spawnSync('git', ['-C', root, 'log', 'HEAD', '--format=%s'], { encoding: 'utf8' });
  if (log.status !== 0) return undefined;
  const merged = new Set();
  for (const subject of log.stdout.split('\n')) {
    const pr = subject.match(/^Merge pull request #\d+ from [^/\s]+\/(\S+)/);
    if (pr) for (const [, n] of pr[1].matchAll(/pant-(\d+)(?!\d)/gi)) merged.add(`PANT-${n}`);
    // A docs or plan commit may only plan the ticket it names.
    const scope = subject.match(/^(?!(?:docs|plan)\()[a-z]+\(([^)]*)\)!?:/);
    if (scope) for (const [, n] of scope[1].matchAll(/PANT-(\d+)(?!\d)/g)) merged.add(`PANT-${n}`);
  }
  const branch = spawnSync('git', ['-C', root, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
  const own = branch.status === 0 ? branch.stdout.trim().match(/^pant-(\d+)-/i) : null;
  if (own) merged.add(`PANT-${own[1]}`);
  return merged;
}

function readYaml(path) {
  try {
    return { value: parse(readFileSync(path, 'utf8')) };
  } catch (error) {
    return { error: error instanceof Error ? error.message.split('\n')[0] : String(error) };
  }
}

/** The tickets a story names: `ticket: PANT-<n>` or a `tickets:` list. */
function storyTickets(story) {
  const list = [];
  if (story.ticket !== undefined) list.push(story.ticket);
  if (Array.isArray(story.tickets)) list.push(...story.tickets);
  return list;
}

/** Reads every epic and story under `root`. */
export function loadEpics(root) {
  const dir = join(root, EPICS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const epicDir = join(EPICS_DIR, entry.name);
      const epicFile = join(epicDir, 'epic.yaml');
      const storiesDir = join(root, epicDir, 'stories');
      const stories = existsSync(storiesDir)
        ? readdirSync(storiesDir)
            .filter((name) => name.endsWith('.yaml'))
            .sort()
            .map((name) => ({ file: join(epicDir, 'stories', name), ...readYaml(join(storiesDir, name)) }))
        : [];
      const epic = existsSync(join(root, epicFile)) ? { file: epicFile, ...readYaml(join(root, epicFile)) } : undefined;
      return { name: entry.name, epic, stories };
    });
}

/** Reads `.pHive/tickets.yaml`: merged tickets without a story file, each with its kind and why. */
export function loadLedger(root) {
  const path = join(root, LEDGER_FILE);
  if (!existsSync(path)) return { entries: new Map(), problems: [] };
  const { value, error } = readYaml(path);
  if (error) return { entries: new Map(), problems: [`${LEDGER_FILE}: not valid YAML: ${error}`] };
  const tickets = value?.tickets;
  if (tickets === null || typeof tickets !== 'object' || Array.isArray(tickets)) {
    return { entries: new Map(), problems: [`${LEDGER_FILE}: expected a "tickets" map`] };
  }
  const entries = new Map();
  const problems = [];
  for (const [ticket, entry] of Object.entries(tickets)) {
    const where = `${LEDGER_FILE}: ${ticket}`;
    if (!TICKET.test(ticket)) problems.push(`${where}: not a ticket id`);
    if (!LEDGER_KINDS.includes(entry?.kind)) {
      problems.push(`${where}: kind must be one of ${LEDGER_KINDS.join(', ')} (a feature needs a story file)`);
    }
    if (typeof entry?.why !== 'string' || entry.why.trim() === '') problems.push(`${where}: no why`);
    entries.set(ticket, entry);
  }
  return { entries, problems };
}

/**
 * Returns one problem per place where the `.pHive` record and what merged disagree. `merged` is the
 * set of merged ticket ids, and every story that waits for a live check is added to `waitingStories`; when undefined (no git history), the checks that need it are skipped.
 */
export function checkStories(root, merged = mergedTickets(root), waitingStories = []) {
  const problems = [];
  const files = testFiles(root);
  const ledger = loadLedger(root);
  problems.push(...ledger.problems);
  const withStory = new Map();
  let liveChecks;
  /** What the live check a story waits for says; undefined when there is no such check. */
  const liveCheck = (id) => {
    liveChecks ??= loadLiveChecks(root)?.checks ?? [];
    return liveChecks.find((check) => check?.id === id);
  };

  // A check may name its tickets itself (the tests do); this repository keeps them beside the plans.
  const planned = join(root, CHECK_TICKETS_FILE);
  const checkTickets = existsSync(planned) ? (parse(readFileSync(planned, 'utf8'))?.tickets ?? {}) : undefined;
  if (checkTickets !== undefined) {
    const ids = new Set((loadLiveChecks(root)?.checks ?? []).map((check) => check?.id));
    for (const id of ids)
      if (!Array.isArray(checkTickets[id]) || checkTickets[id].length === 0)
        problems.push(`${LIVE_CHECKS_FILE}: ${id}: no ticket in ${CHECK_TICKETS_FILE}`);
    for (const id of Object.keys(checkTickets))
      if (!ids.has(id)) problems.push(`${CHECK_TICKETS_FILE}: ${id} is not in ${LIVE_CHECKS_FILE}`);
  }

  for (const { epic, stories } of loadEpics(root)) {
    const statuses = [];
    for (const { file, value: story, error } of stories) {
      if (error) {
        problems.push(`${file}: not valid YAML: ${error}`);
        continue;
      }
      const status = story?.status;
      statuses.push({ file, status });
      if (!STORY_STATUSES.includes(status)) {
        problems.push(`${file}: status "${status}" is not one of ${STORY_STATUSES.join(', ')}`);
      }
      const waitsFor = story?.waits_for;
      const check = waitsFor === undefined ? undefined : liveCheck(waitsFor);
      const live = check?.status;
      const about = storyTickets(story ?? {}).some((ticket) =>
        (check?.tickets ?? checkTickets?.[waitsFor])?.includes(ticket),
      );
      if (waitsFor !== undefined) {
        if (live === undefined) problems.push(`${file}: waits for "${waitsFor}", which is not in ${LIVE_CHECKS_FILE}`);
        else if (!about) problems.push(`${file}: waits for ${waitsFor}, which does not name its ticket`);
        else if (live === 'passed' && !FINISHED.has(status))
          problems.push(`${file}: says ${status} but waits for ${waitsFor}, which has passed`);
        else if (live !== 'passed' && status === 'done')
          problems.push(`${file}: says done but waits for ${waitsFor}, which has not passed`);
      }
      const waiting = status === 'in_review' && about && (live === 'not_run' || live === 'failed');
      if (waiting)
        waitingStories.push(
          live === 'failed'
            ? `${file}: its live check ${waitsFor} FAILED; repair it and run the check again`
            : `${file} waits for the live check ${waitsFor}, which nobody has run yet`,
        );
      const tickets = storyTickets(story);
      for (const ticket of tickets) {
        if (typeof ticket !== 'string' || !TICKET.test(ticket)) {
          problems.push(`${file}: ticket "${ticket}" is not a ticket id`);
          continue;
        }
        if (withStory.has(ticket)) problems.push(`${file}: ${ticket} is also the ticket of ${withStory.get(ticket)}`);
        withStory.set(ticket, file);
        if (merged?.has(ticket) && !FINISHED.has(status) && !waiting) {
          problems.push(`${file}: says ${status} although ${ticket} has merged`);
        }
      }
      if (status === 'done') {
        const proof = Array.isArray(story.proof) ? story.proof : [];
        if (proof.length === 0) problems.push(`${file}: done but names no proving test under "proof"`);
        for (const path of proof) {
          if (typeof path === 'string' && path.startsWith(OPS_PREFIX) && path.length > OPS_PREFIX.length) continue;
          if (typeof path !== 'string' || !existsSync(join(root, path))) {
            problems.push(`${file}: proof "${path}" does not exist`);
          }
        }
        for (const name of testNames(readFileSync(join(root, file), 'utf8'))) {
          if (!resolvesTest(name, files)) problems.push(`${file}: names test "${name}", which does not exist`);
        }
      }
      if (status === 'dropped' && (typeof story.reason !== 'string' || story.reason.trim() === '')) {
        problems.push(`${file}: dropped but gives no reason`);
      }
    }

    if (epic?.error) {
      problems.push(`${epic.file}: not valid YAML: ${epic.error}`);
    } else if (epic) {
      const status = epic.value?.status;
      if (!EPIC_STATUSES.includes(status)) {
        problems.push(`${epic.file}: status "${status}" is not one of ${EPIC_STATUSES.join(', ')}`);
      }
      if (status === 'done') {
        for (const story of statuses.filter((s) => !FINISHED.has(s.status))) {
          problems.push(`${epic.file}: says done while ${basename(story.file)} says ${story.status}`);
        }
      }
      if ((status === 'planned' || status === 'in_planning') && statuses.some((s) => s.status === 'done')) {
        problems.push(`${epic.file}: says ${status} while some of its stories are done`);
      }
    }
  }

  if (merged) {
    for (const ticket of [...merged].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))) {
      if (withStory.has(ticket) || ledger.entries.has(ticket)) continue;
      problems.push(
        `${ticket} has merged but has no story file: add "ticket: ${ticket}" to its story under ${EPICS_DIR}/*/stories/, or list it in ${LEDGER_FILE} if it adds no behaviour`,
      );
    }
    for (const ticket of ledger.entries.keys()) {
      if (withStory.has(ticket)) problems.push(`${LEDGER_FILE}: ${ticket} has a story file (${withStory.get(ticket)})`);
    }
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)));
  const merged = mergedTickets(root);
  if (merged === undefined)
    process.stdout.write('story-status: not the top of a git repository; merged tickets not checked\n');
  const waiting = [];
  const problems = checkStories(root, merged, waiting);
  for (const story of waiting) process.stdout.write(`story-status: open: ${story}\n`);
  for (const problem of problems) process.stderr.write(`story-status: ${problem}\n`);
  if (problems.length > 0) process.exit(1);
  process.stdout.write(`story-status: ok${merged ? `, ${merged.size} merged ticket(s) accounted for` : ''}\n`);
}
