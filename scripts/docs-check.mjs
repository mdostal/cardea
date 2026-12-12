#!/usr/bin/env node
// docs-check: required statements must be present in the docs that carry them.
// Each case names a file, an optional section heading the statements must sit
// under, and the phrases that must appear (case-insensitive). Prints
// "docs-check: <case>: <file>: missing \"<phrase>\"" for every miss.
// Exit 0 when every case passes, 1 otherwise.
//
//   node scripts/docs-check.mjs [repository-root]
//
// F1b (f1-docs-reconcile) adds the required security statements and the stale
// strings; F4 and F5 stories add the docs/adapters.md cases.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** @typedef {{ name: string, file: string, section?: string, required: string[] }} DocsCase */

/** @type {DocsCase[]} */
export const CASES = [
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
];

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
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? resolve(process.argv[2]) : defaultRoot;
  const problems = check(root);
  for (const problem of problems) process.stderr.write(`docs-check: ${problem}\n`);
  if (problems.length > 0) process.exit(1);
  process.stdout.write(`docs-check: ${CASES.length} case(s) ok\n`);
}
