#!/usr/bin/env node
// docs-check: required statements must be present in the docs that carry them,
// and stale strings must be absent from the docs a newcomer reads.
// Each case names a file, an optional section heading the statements must sit
// under, the phrases that must appear and the phrases that must not
// (case-insensitive). Prints
// "docs-check: <case>: <file>: missing \"<phrase>\"" for every miss,
// "docs-check: <case>: <file>: forbidden \"<phrase>\"" for every forbidden hit and
// "docs-check: stale string: <file>: \"<phrase>\"" for every stale string found.
// "docs-check: unknown command: <file>: \"cardea <words>\"" for every command in the README or docs/
// that the built program does not have (M5.89); that part is skipped with a notice before a build.
// "docs-check: story-status: <problem>" for every place where the .pHive epics and stories disagree
// with what merged, or a done story names no proving test that exists (scripts/story-status.mjs, PANT-2783).
// Exit 0 when every case passes, no stale string remains, every command exists and the story record holds, 1 otherwise.
//
//   node scripts/docs-check.mjs [repository-root]   # another root: its commands are not checked
//
// F1b (f1-docs-reconcile) adds the required security statements and the stale
// strings; F4 and F5 stories add the docs/adapters.md cases.

import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkClaims, checkReleaseNotes, loadLedger, validateLedger } from './live-checks.mjs';
import { checkSiteClaims } from './site-build.mjs';
import { checkStories } from './story-status.mjs';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** @typedef {{ name: string, file: string, section?: string, required: string[], forbidden?: string[] }} DocsCase */

/** @type {DocsCase[]} */
export const CASES = [
  {
    // S1.127 (s1-wizard-e2e): the operator guide states what the first receptionist cannot do yet.
    name: 'first-receptionist.md carries the required statements',
    file: 'docs/first-receptionist.md',
    section: 'Known limits',
    required: [
      'quick-tunnel address changes on every start',
      'trial account limits',
      'transcript-only voice',
      'simulated local forward',
    ],
  },
  {
    // S1.127: the guide names the commands of the path and says the real-provider run is not done.
    name: 'first-receptionist.md names the path and the state of the acceptance run',
    file: 'docs/first-receptionist.md',
    required: [
      'cardea init',
      'cardea talk <slug>',
      'cardea start',
      'cardea settings wizard <slug> phone',
      'answers.example.yaml',
      'Status: not done',
    ],
  },
  {
    // B1.7 (f1-docs-reconcile): the security limits an operator must read before running Cardea.
    name: 'README has the Security notes',
    file: 'README.md',
    section: 'Security notes',
    required: ['not secure erase', 'unencrypted at rest', 'trusted in-process code', 'no dynamic loading'],
  },
  {
    // s31-readme (PANT-3696): a stranger finds how to contribute and how to report a security fault.
    name: 'README links the contributing guide and the security policy',
    file: 'README.md',
    section: 'Contributing and security reports',
    required: ['docs/contributing.md', 'SECURITY.md'],
  },
  {
    // B1.7: the engine boundary test is a lint, and the engine README says so.
    name: 'engine README states the boundary check is a lint',
    file: 'packages/conversation/README.md',
    required: ['lint, not a sandbox'],
  },
  {
    // B1.7: the local hooks are a convenience, and the contributing guide says so.
    name: 'contributing guide states the hooks are bypassable',
    file: 'docs/contributing.md',
    required: ['bypassable'],
  },
  {
    // S11.17 (s11-company-assistant-study): the study states what the acceptance asks for.
    name: 'company-assistant study has its required sections',
    file: 'docs/research/company-assistant.md',
    required: [
      '## What the profile holds',
      '## Where each piece lives',
      '## How it is filled',
      '## Who may ask what',
      '## What it must never do',
      '## Threats and controls',
      '## Stories for a later epic',
    ],
  },
  {
    // B4.23 (f4-paper-calls-adapter): the paper adapter and its gap list.
    name: 'adapters.md has the paper phone-channel adapter and its gap list',
    file: 'docs/adapters.md',
    section: 'Paper adapter: phone channel (Twilio-shaped)',
    required: [
      // the descriptor sketch, written against the F4 types
      'id: "channel.phone-example"',
      'capability: "channel"',
      'kind: "live"',
      'pathSuffix: "/voice/inbound"',
      'pathSuffix: "/voice/media"',
      'rawBody: true',
      'ACCOUNT_ID',
      'AUTH_SECRET',
      'receptionistOnly: true',
      'settingsSchema',
      'wizardSteps',
      'doctor(',
      'create(scope, settings)',
      // the drain rule and the Transport port
      'dispose()',
      'Transport',
      'inbound',
      'send(',
      'terminate(',
      // the gap list: one phrase per required gap
      'Gaps found',
      'route mounting by the core',
      'receptionist-binding lookup',
      'opaque route id',
      'raw-body access',
      'websocket upgrade',
      'a `Transport` implementation',
      'in-memory per-call state',
      'provider signature verification',
      '`numbers` capability',
      '`voice_runtime` composition',
      'contact assurance',
      'carrier attestation',
    ],
  },
  {
    // B4.24, B4.14, B4.35 (f4-adapters-doc): the limits of the adapter mechanism, as exact phrases,
    // and the rule that only the channel adapter sets contact assurance.
    name: 'adapters.md carries the required statements',
    file: 'docs/adapters.md',
    required: [
      'core mounts adapter routes; the public module never sees adapters',
      'no dynamic loading',
      'lint, not a sandbox',
      'not secure erase',
      'trusted in-process code',
      'no adapters outside this repository',
      'unencrypted at rest',
      'only the channel adapter sets `assurance`, never the model',
    ],
  },
  {
    // f4-adapters-doc: the ten capability ids, and the two kinds of `channel`.
    name: 'adapters.md names the ten capability ids',
    file: 'docs/adapters.md',
    section: 'Capabilities',
    required: [
      '`secrets`',
      '`memory`',
      '`llm`',
      '`stt`',
      '`tts`',
      '`channel`',
      '`numbers`',
      '`voice_runtime`',
      '`calendar`',
      '`email`',
      '`message`',
      '`live`',
      '`calls` and `meetings` do not exist',
    ],
  },
  {
    // f4-adapters-doc: `calls` and `meetings` are never a capability id or the prefix of an adapter id.
    name: 'adapters.md never uses calls or meetings as a capability id',
    file: 'docs/adapters.md',
    required: [],
    forbidden: [
      'capability: "calls"',
      'capability: "meetings"',
      "capability: 'calls'",
      "capability: 'meetings'",
      '`calls.',
      '`meetings.',
      '"calls.',
      '"meetings.',
    ],
  },
  {
    // f4-adapters-doc: the README section and the three limits an operator must know.
    name: 'README has the Adapters section with the operator limits',
    file: 'README.md',
    section: 'Adapters',
    required: ['docs/adapters.md', 'other local users only', 'nothing is encrypted at rest', '/proc', 'docker inspect'],
  },
  {
    // B5.13 (f5-memory-contract-builtin): the no-tools invariant.
    name: 'adapters.md states the no-tools invariant',
    file: 'docs/adapters.md',
    section: 'No-tools invariant',
    required: [
      'offers the model no tools',
      '`NoToolsMarker`',
      '__noTools: true',
      '`LlmRequest.noTools`',
      'no tool and no tool choice',
      'origin: "memory"',
      'never as part of the fixed rules',
      'The model cannot write memory',
    ],
  },
  {
    // B5.23 (f5-memory-contract-builtin): memory is keyed on contact and receptionist.
    name: 'adapters.md states how memory is keyed and guarded',
    file: 'docs/adapters.md',
    section: 'Memory: `memory.builtin`',
    required: [
      'Keyed on the contact, never on a session',
      'No method takes or stores a channel session id',
      'Private by default',
      '`carrier_attested`',
      '<adapter-id>/<key>',
      'only `PublicEntry`',
    ],
  },
  {
    // B5.21 (f5-adapters-doc): docs/adapters.md covers settings, the memory contract,
    // the swap rule, the install-level public_base_url and the guarded reader.
    name: 'adapters.md is complete: Settings',
    file: 'docs/adapters.md',
    section: 'Settings',
    required: ['recording', 'safety', 'settings_revision'],
  },
  {
    name: 'adapters.md is complete: The memory contract',
    file: 'docs/adapters.md',
    section: 'The memory contract',
    required: ['contact and receptionist', 'channel session id', '`carrier_attested`'],
  },
  {
    name: 'adapters.md is complete: The swap rule',
    file: 'docs/adapters.md',
    section: 'The swap rule',
    required: ['stays at rest', 'not read', 'receives all writes', 'confirmed_via: yes-flag'],
  },
  {
    name: 'adapters.md is complete: Install-level `public_base_url`',
    file: 'docs/adapters.md',
    section: 'Install-level `public_base_url`',
    required: ['https', 'CARDEA_PUBLIC_BASE_URL'],
  },
  {
    name: 'adapters.md is complete: The guarded reader',
    file: 'docs/adapters.md',
    section: 'The guarded reader',
    required: ['guardedPublicReader', '@cardea/conversation/public', 'fail closed', 'PublicEntry'],
  },
  {
    // B6b.23 (f6b-mcp-server): control-surfaces.md carries the stdio MCP authority warning.
    name: 'control-surfaces.md carries the stdio warning',
    file: 'docs/control-surfaces.md',
    required: ["a stdio mcp client acts with the operator's own authority; it is the operator"],
  },
  {
    // B6b.27 (f6b-scopes-tokens): control-surfaces.md shows the file-reference form for HTTP MCP clients.
    name: 'control-surfaces.md shows the file-reference form',
    file: 'docs/control-surfaces.md',
    required: ['reference the header file, never paste the token'],
  },
  {
    // M5.85 (m5-receptionist-remove-backup): receptionist-lifecycle.md states what is and is not erased.
    name: 'receptionist-lifecycle.md carries the erasure statement',
    file: 'docs/receptionist-lifecycle.md',
    section: 'What is erased and what is not',
    required: [
      'knowledge, contacts, calls, transcripts, messages, settings',
      'adapter files',
      'route bindings',
      'contacts outbox',
      'backups already made',
      'recordings at the carrier',
      'stays rented until you release it',
      'external memory system',
      '--purge-secrets',
      'log files',
    ],
  },
  // B7.9 (f7-handoff-dod): docs/handoff-epic-2.md carries the six required section headings.
  ...[
    'What the next epic builds',
    'What it can rely on',
    'What it must not assume',
    'Three suites before contracts',
    'Dockerfile notes',
    'Voice runtime and recording notes',
  ].map((heading) => ({
    name: `handoff-epic-2.md has heading "${heading}"`,
    file: 'docs/handoff-epic-2.md',
    section: heading,
    required: [],
  })),
  {
    // m5-forget-export-retention: data-handling.md says how to erase, export and set retention.
    name: 'data-handling.md names the commands and the default',
    file: 'docs/data-handling.md',
    required: [
      'cardea contacts forget <slug> --phone',
      'cardea memory export <slug> --to',
      'cardea retention run <slug> --dry-run',
      'Everything is kept until you set a period',
      'People who share a number are erased together',
    ],
  },
  {
    // m5-forget-export-retention: what stays out of Cardea's reach is said, not implied.
    name: 'data-handling.md says what cannot be erased',
    file: 'docs/data-handling.md',
    section: 'What Cardea cannot erase',
    required: [
      'Backups already made',
      'Recordings held by the provider',
      'Logs held by the provider',
      'external memory system',
    ],
  },
  {
    // M5-G (m5-graph-sqlite-builtin): docs/memory.md describes the graph, kinds, relations, file location, search and isolation.
    name: 'memory.md describes the built-in knowledge graph',
    file: 'docs/memory.md',
    required: [
      'receptionists/<slug>/cardea.db',
      'each receptionist has its own',
      'kg_nodes',
      'kg_public_fts',
      'relates_to_operator',
      'fts5',
      'plain words',
    ],
  },
  {
    // PANT-2731: the README says how the verify test step treats a crashed test worker.
    name: 'README describes the verify test step rerunning crashed test files',
    file: 'README.md',
    section: 'Development',
    required: [
      'npm run test:verify',
      'scripts/test-rerun-crashed.mjs',
      'only the test files whose worker crashed',
      'never rerun',
      'verify test:',
      '`npm test` is plain `vitest run`',
    ],
  },
  {
    // M5.89 (m5-acceptance-handoff): the README walks an operator from a file to an answered question.
    name: 'README walks through giving a receptionist knowledge',
    file: 'README.md',
    section: 'Give your receptionist knowledge',
    required: [
      'public: true',
      'cardea knowledge import studio knowledge.yaml',
      'cardea knowledge public studio',
      'cardea settings rules set studio answers',
      'response_rules.may_respond true',
      'cardea talk studio',
    ],
  },
  {
    // M5.89: docs/memory.md says what a swap of the memory adapter does and does not do.
    name: 'memory.md describes using another memory system',
    file: 'docs/memory.md',
    section: 'Using another memory system',
    required: ['memory.mcp', 'A swap copies nothing', 'never sent to the memory server', 'mem0 is not shipped'],
  },
  {
    // M5.89: docs/response-rules.md names the switches and who may change them.
    name: 'response-rules.md names the switches and who may change them',
    file: 'docs/response-rules.md',
    required: ['The four switches', 'never_say', 'cardea approve', 'when_unknown', 'a person at the terminal'],
  },
  {
    // M5.89: docs/receptionist-types.md names the types and the limit on account answers.
    name: 'receptionist-types.md names the three types and the assurance rule',
    file: 'docs/receptionist-types.md',
    required: ['`incoming-calls`', '`full`', '`internal-call-centre`', 'min_assurance', 'carrier_attested'],
  },
  {
    // M5-K (m5-knowledge-ops): docs/knowledge.md describes the file format, the two statement types and what public means.
    name: 'knowledge.md describes operator knowledge, statements and what public means',
    file: 'docs/knowledge.md',
    required: [
      'version: 1',
      'experience',
      'network',
      'a policy can never be public',
      'a public entry is text a caller can hear',
      'cardea approve <id>',
      'the whole file is checked before anything is written',
      'it is idempotent by id',
      '--dry-run',
      '--prune',
      'not supported by <adapter id>',
      'never names a person',
    ],
  },
];

/** B1.7: strings that described an earlier plan and must not come back. */
export const STALE_STRINGS = ['Postgres-ready', 'queued to tack into'];

/**
 * The docs a newcomer reads, where stale strings are checked. Planning documents
 * under `.pHive/epics/` and `.pHive/planning/` are history and are not checked.
 */
export const STALE_FILES = [
  'README.md',
  'KICKOFF.md',
  'CLAUDE.md',
  'docs/deep-dive/*.md',
  '.pHive/CONTEXT.md',
  '.pHive/project-profile.yaml',
];

/**
 * s31-readme (PANT-3696): names of the operator's private systems, which a stranger reading the README
 * cannot know. Matched as whole words, case-insensitive; `PANT-<n>` is a ticket of the private tracker.
 */
export const INTERNAL_WORDS = [
  'Pantheon',
  'Rolodex',
  'Mnemosyne',
  'Portunus',
  'Heimdall',
  'Janus',
  'Consus',
  'Votum',
  'Suada',
  'GigRadar',
  'Argus',
  'Vesta',
  'Vulcan',
  'Multica',
  'Auriga',
  'pHive',
  'god',
  'PANT-<n>',
];

/** The pages a stranger reads first, where no internal word may appear. */
export const INTERNAL_WORD_FILES = ['README.md', 'site/index.html'];

const wordPattern = (word) =>
  word === 'PANT-<n>' ? /(^|[^A-Za-z0-9])(PANT-\d+)/gi : new RegExp(`(^|[^A-Za-z0-9])(${word})(?![A-Za-z0-9])`, 'gi');

/** Returns one problem per internal word in the files a stranger reads first, with its line. */
export function checkInternalWords(root = defaultRoot, files = INTERNAL_WORD_FILES, words = INTERNAL_WORDS) {
  const problems = [];
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, at) => {
        for (const word of words) {
          for (const match of line.matchAll(wordPattern(word))) {
            problems.push(`internal word: ${file}:${at + 1}: "${match[2]}"`);
          }
        }
      });
  }
  return problems;
}

/** The heading where the README's first screen ends: below it is the part for developers. */
export const FIRST_SCREEN_END = 'Install from a clone';

/** The README's first screen: everything above `## Install from a clone` (the whole text without it). */
export function firstScreen(readme) {
  const end = readme.search(new RegExp(`^## ${FIRST_SCREEN_END}$`, 'm'));
  return end === -1 ? readme : readme.slice(0, end);
}

/**
 * The README's first screen makes the same promises as release notes: a claim whose live check
 * (docs/live-checks.yaml) has not passed is left out or marked "not proven live" in the same item.
 */
export function checkReadmeClaims(root = defaultRoot, ledger = loadLedger(root)) {
  const path = join(root, 'README.md');
  if (!existsSync(path)) return [];
  return checkClaims('README.md', firstScreen(readFileSync(path, 'utf8')), ledger).map(
    (problem) => `README first screen: ${problem}`,
  );
}

/** The website (site/index.html) makes the same promises: each claim has a passed live check or says it is not proven. */
export function checkSitePageClaims(root = defaultRoot, ledger = loadLedger(root)) {
  const path = join(root, 'site', 'index.html');
  if (!existsSync(path)) return [];
  return checkSiteClaims('site/index.html', readFileSync(path, 'utf8'), ledger).map((problem) => `website: ${problem}`);
}

/** The pages whose relative links are followed: the README, the sections moved out of it and the policy. */
export const LINK_FILES = ['README.md', 'docs/original-vision.md', 'SECURITY.md'];

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
export function headingAnchor(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Every anchor of a markdown text, with GitHub's `-1`, `-2` for repeated headings; code is skipped. */
function anchorsOf(text) {
  const seen = new Map();
  const anchors = new Set();
  for (const line of withoutFences(text).split('\n')) {
    const match = /^#{1,6} (.+?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const base = headingAnchor(match[1].replace(/`/g, ''));
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

const withoutFences = (text) => text.replace(/^[ \t]*(`{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '');
const withoutCode = (text) => withoutFences(text).replace(/`[^`\n]*`/g, '');

/** Returns one problem per relative link (file or heading) in `files` that leads nowhere. */
export function checkLinks(root = defaultRoot, files = LINK_FILES) {
  const problems = [];
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) {
      problems.push(`${file}: file is missing`);
      continue;
    }
    const text = readFileSync(path, 'utf8');
    for (const [, target] of withoutCode(text).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const [where, anchor] = target.split('#');
      const linked = where === '' ? path : resolve(dirname(path), decodeURIComponent(where));
      if (!existsSync(linked)) {
        problems.push(`${file}: broken link "${target}"`);
        continue;
      }
      if (anchor === undefined || anchor === '') continue;
      if (!linked.endsWith('.md') || !anchorsOf(readFileSync(linked, 'utf8')).has(anchor.toLowerCase())) {
        problems.push(`${file}: broken link "${target}"`);
      }
    }
  }
  return problems;
}

/** Expands STALE_FILES under `root`: a `dir/*.md` entry lists that directory; missing files are skipped. */
export function staleFiles(root, patterns = STALE_FILES) {
  const files = [];
  for (const pattern of patterns) {
    const star = pattern.indexOf('/*');
    if (star === -1) {
      if (existsSync(join(root, pattern))) files.push(pattern);
      continue;
    }
    const dir = pattern.slice(0, star);
    const suffix = pattern.slice(star + 2);
    if (!existsSync(join(root, dir))) continue;
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (name.endsWith(suffix)) files.push(`${dir}/${name}`);
    }
  }
  return files;
}

/** Returns one problem per stale string found in a checked file (case-insensitive). */
export function checkStale(root = defaultRoot, strings = STALE_STRINGS, patterns = STALE_FILES) {
  const problems = [];
  for (const file of staleFiles(root, patterns)) {
    const haystack = readFileSync(join(root, file), 'utf8').toLowerCase();
    for (const phrase of strings) {
      if (haystack.includes(phrase.toLowerCase())) problems.push(`stale string: ${file}: "${phrase}"`);
    }
  }
  return problems;
}

/**
 * Returns the text of the section that starts at `heading` (any level) and
 * ends at the next heading of the same or a higher level, or undefined.
 */
export function sectionText(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^#{1,6} /.test(line) && line.replace(/^#+ /, '').trim() === heading);
  if (start === -1) return undefined;
  const level = lines[start].match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const match = lines[i].match(/^(#{1,6}) /);
    if (match && match[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Runs every case against `root`; returns the list of problems (empty when clean). */
export function check(root = defaultRoot, cases = CASES) {
  const problems = [];
  for (const docsCase of cases) {
    const path = join(root, docsCase.file);
    if (!existsSync(path)) {
      problems.push(`${docsCase.name}: ${docsCase.file}: file is missing`);
      continue;
    }
    let text = readFileSync(path, 'utf8');
    if (docsCase.section) {
      const section = sectionText(text, docsCase.section);
      if (section === undefined) {
        problems.push(`${docsCase.name}: ${docsCase.file}: missing heading "${docsCase.section}"`);
        continue;
      }
      text = section;
    }
    const haystack = text.toLowerCase();
    for (const phrase of docsCase.required) {
      if (!haystack.includes(phrase.toLowerCase())) {
        problems.push(`${docsCase.name}: ${docsCase.file}: missing "${phrase}"`);
      }
    }
    for (const phrase of docsCase.forbidden ?? []) {
      if (haystack.includes(phrase.toLowerCase())) {
        problems.push(`${docsCase.name}: ${docsCase.file}: forbidden "${phrase}"`);
      }
    }
  }
  return problems;
}

/** The documents whose commands are checked: what an operator reads. */
export const COMMAND_FILES = [
  'README.md',
  'docs/*.md',
  'AGENTS.md',
  'llms.txt',
  'skills/cardea-setup/*.md',
  'skills/cardea-operate/*.md',
  'skills/cardea-settings/*.md',
  'skills/cardea-move-to-server/*.md',
];

/**
 * The commands a text names as code, fenced or inline: the words after `cardea` up to the first that is
 * no plain word (`<slug>`, `--flag`, `…`). Prose is left alone.
 */
export function commandsIn(text) {
  const code = [];
  const prose = text.replace(/^[ \t]*(`{3,})[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm, (_all, _fence, body) => {
    code.push(...body.split('\n').map((line) => line.replace(/(^|\s)#.*$/, '')));
    return '';
  });
  code.push(...[...prose.matchAll(/`([^`\n]+)`/g)].map(([, inline]) => inline));
  return code.flatMap((line) =>
    [...line.matchAll(/(?:^|[\s;|&({])cardea((?: [a-z][a-z0-9-]*)+)(?=$|[^\w./:=@-])/g)].map(([, words]) =>
      words
        .trim()
        .split(' ')
        // `docker exec cardea cardea status`: the first is the container's name.
        .filter((word, at) => at > 0 || word !== 'cardea'),
    ),
  );
}

/**
 * Returns one problem per command that `program` (a commander program) does not have. A group named alone
 * is fine; the words after a command are its arguments.
 */
export function checkCommands(root, program, patterns = COMMAND_FILES) {
  const problems = new Set();
  for (const file of staleFiles(root, patterns)) {
    for (const words of commandsIn(readFileSync(join(root, file), 'utf8'))) {
      let at = program;
      for (const word of words) {
        if (at.commands.length === 0) break;
        const next = at.commands.find((one) => one.name() === word || one.aliases().includes(word));
        if (next === undefined && word !== 'help')
          problems.add(`unknown command: ${file}: "cardea ${words.join(' ')}"`);
        if (next === undefined) break;
        at = next;
      }
    }
  }
  return [...problems];
}

/** The built program, or undefined before `npm run build`. */
async function builtProgram() {
  const dist = join(defaultRoot, 'apps/receptionist/dist');
  if (!existsSync(join(dist, 'cli/program.js'))) return undefined;
  const load = (path) => import(pathToFileURL(join(dist, path)).href);
  const [{ createProgram }, { operations }] = await Promise.all([load('cli/program.js'), load('operations/index.js')]);
  const quiet = () => {};
  return createProgram({
    registry: operations,
    services: {},
    env: {},
    stdout: quiet,
    stderr: quiet,
    setExitCode: quiet,
  });
}

/**
 * S11.03 (s11-install-rehearsal): the fenced `sh` command block under `## Install from a clone`
 * in README.md must match the `# BEGIN-INSTALL-COMMANDS` ... `# END-INSTALL-COMMANDS` block in
 * `scripts/install-rehearsal` line for line.
 */
export function checkInstallRehearsalSync(root = defaultRoot) {
  const readmePath = join(root, 'README.md');
  const scriptPath = join(root, 'scripts/install-rehearsal');
  if (!existsSync(readmePath) || !existsSync(scriptPath)) {
    if (root === defaultRoot) {
      return ['install-rehearsal sync: README.md or scripts/install-rehearsal is missing'];
    }
    return [];
  }
  const readme = readFileSync(readmePath, 'utf8');
  const section = sectionText(readme, 'Install from a clone');
  if (section === undefined) {
    return ['install-rehearsal sync: README.md: missing heading "Install from a clone"'];
  }
  const fenceMatch = section.match(/```sh\n([\s\S]*?)```/);
  if (!fenceMatch) {
    return ['install-rehearsal sync: README.md: missing ```sh block under "Install from a clone"'];
  }
  const readmeBlock = fenceMatch[1].trim();

  const script = readFileSync(scriptPath, 'utf8');
  const markerMatch = script.match(/# BEGIN-INSTALL-COMMANDS\n([\s\S]*?)\n# END-INSTALL-COMMANDS/);
  if (!markerMatch) {
    return [
      'install-rehearsal sync: scripts/install-rehearsal: missing # BEGIN-INSTALL-COMMANDS / # END-INSTALL-COMMANDS markers',
    ];
  }
  const scriptBlock = markerMatch[1].trim();

  if (readmeBlock !== scriptBlock) {
    return ['install-rehearsal sync: README.md "Install from a clone" block does not match scripts/install-rehearsal'];
  }
  return [];
}

/**
 * The ledger of live checks (PANT-2782): well formed, and no release note promises a behaviour whose
 * live check has not passed unless it says "not proven live".
 */
export function checkLiveChecks(root = defaultRoot) {
  const ledger = loadLedger(root);
  return [...validateLedger(ledger), ...checkReleaseNotes(root, ledger)];
}

// Scratch storage is fine for output. Executables must come from the checkout.
function scratchCommands(root) {
  const problems = [];
  const files = globSync(['*.md', '{docs,apps,packages,examples,test}/**/*.{md,mdx,rst,adoc}'], {
    cwd: root,
    exclude: ['**/node_modules/**', '**/dist/**'],
  });
  const command =
    /(?:\b(?:node|tsx|bash|sh|python3?|cd|source|run|execute)\s+(?:--?[\w-]+\s+)*|^\s*|[`;&|]\s*)["'`]?[^\s`"']*(?:\bscratch|\$\{?(?:scratch|tmpdir)\}?|\/tmp)\//i;
  for (const file of files) {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (command.test(line)) problems.push(`scratch command in ${file}:${index + 1}`);
    });
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? resolve(process.argv[2]) : defaultRoot;
  // Only for this repository: a copy of its documents has no program of its own.
  const program = root === defaultRoot ? await builtProgram() : undefined;
  if (program === undefined && root === defaultRoot)
    process.stdout.write('docs-check: commands not checked; run npm run build first\n');
  const commands = program === undefined ? [] : checkCommands(root, program);
  const waiting = [];
  const problems = [
    ...check(root),
    ...checkStale(root),
    ...scratchCommands(root),
    ...commands,
    ...checkInstallRehearsalSync(root),
    ...checkLiveChecks(root),
    ...checkReadmeClaims(root),
    ...checkSitePageClaims(root),
    ...checkInternalWords(root),
    ...checkLinks(root),
    ...checkStories(root, undefined, waiting).map((problem) => `story-status: ${problem}`),
  ];
  for (const problem of problems) process.stderr.write(`docs-check: ${problem}\n`);
  if (problems.length > 0) process.exit(1);
  for (const story of waiting) process.stdout.write(`docs-check: open: ${story}\n`);
  const known = program === undefined ? '' : ', every command exists';
  process.stdout.write(
    `docs-check: ${CASES.length} case(s) ok, no stale strings, release notes honest${known}, stories match what merged\n`,
  );
}
