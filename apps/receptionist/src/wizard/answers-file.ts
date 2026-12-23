// The answers file of a scripted setup (`--answers <file>`, R0.16, s1-wizard-e2e). It is the setup
// answers document, one answer per line:
//
//   slug: studio
//   brand: Example Studio
//   reach.phone: false
//   llm.openai.API_KEY_FILE: /run/secrets/model-key
//
// The file is the flat subset of YAML this needs: `key: value` lines, `#` comments, values that are
// true, false, or text (quoted or not). A JSON object of the same keys is accepted too. Only a choice may nest its skip flag,
// and "How it is built" its pieces:
//
//   stack: recommended          # or custom
//   stack:
//     voice_runtime: voice_runtime.livekit
//     llm: llm.openai-compatible
//
// Other nesting is refused with its line number, so a typo cannot become a silently dropped answer.
//
// A protected value is never in the file. A key ending in `_FILE` names a file that holds one; the
// value is read here into a `Secret`, keyed like its field, and travels beside the answers. A
// protected value written inline is refused by the wizard itself, which names the field.
import { readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { type Answers, Secret } from '@cardea/conversation';
import { SETUP_CHOICES } from './steps/core.js';
import { normalizeStackAnswers, STACK_KEY } from './steps/stack.js';

const FILE_SUFFIX = '_FILE';

/**
 * Answers keys that moved to another step, by their old name. The Plivo line's Deepgram key is asked by
 * `stt.deepgram` since PANT-2932; an answers file written before still sets it.
 */
const MOVED_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'channel.phone-plivo.DEEPGRAM_API_KEY': 'stt.deepgram.DEEPGRAM_API_KEY',
});

/** `key` by its current name; a `_FILE` key follows its field. */
function currentKey(key: string): string {
  const file = key.endsWith(FILE_SUFFIX);
  const moved = MOVED_KEYS[file ? key.slice(0, -FILE_SUFFIX.length) : key];
  return moved === undefined ? key : `${moved}${file ? FILE_SUFFIX : ''}`;
}
const KEY = /^[A-Za-z][A-Za-z0-9_.-]*$/;
/** The longest protected value read from a file. */
const MAX_SECRET_BYTES = 8192;

export type LoadedAnswers =
  { ok: true; answers: Answers; secrets: ReadonlyMap<string, Secret> } | { ok: false; reason: string };

const refused = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function scalar(raw: string, line: number): { ok: true; value: string | boolean } | { ok: false; reason: string } {
  const text = raw.trim();
  if (text === 'true') return { ok: true, value: true };
  if (text === 'false') return { ok: true, value: false };
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    if (text.length < 2 || text.at(-1) !== quote) return refused(`line ${line}: the quoted value is not closed.`);
    const inner = text.slice(1, -1);
    if (quote === "'") return { ok: true, value: inner.replace(/''/g, "'") };
    try {
      return { ok: true, value: String(JSON.parse(text)) };
    } catch {
      return refused(`line ${line}: the quoted value is not valid.`);
    }
  }
  if (/^[[{&*!|>%@`]/.test(text)) {
    return refused(
      `line ${line}: only text, true and false are values here; put text that starts like this in quotes.`,
    );
  }
  // A trailing comment after an unquoted value.
  const comment = text.search(/\s#/);
  return { ok: true, value: comment === -1 ? text : text.slice(0, comment).trimEnd() };
}

function parseLines(
  source: string,
): { ok: true; entries: [string, string | boolean][] } | { ok: false; reason: string } {
  const entries: [string, string | boolean][] = [];
  const seen = new Set<string>();
  const lines = source.split(/\r?\n/);
  let section: string | undefined;
  /** Inside a nested `stack:` block: each indented line is one piece. */
  let stack = false;
  let pieces = 0;
  const emptyStack = () => refused(`${STACK_KEY}: give recommended, custom, or one indented piece: adapter line.`);
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    if (raw.trim() === '' || raw.trim().startsWith('#') || raw.trim() === '---') continue;
    if (stack && /^ +[A-Za-z]/.test(raw)) {
      const colon = raw.indexOf(':');
      const key = colon === -1 ? '' : `${STACK_KEY}.${raw.slice(0, colon).trim()}`;
      if (!KEY.test(key)) return refused(`line ${line}: expected an indented piece: adapter.`);
      if (seen.has(key)) return refused(`line ${line}: ${key} is given twice.`);
      seen.add(key);
      const value = scalar(raw.slice(colon + 1), line);
      if (!value.ok) return value;
      entries.push([key, value.value]);
      pieces += 1;
      continue;
    }
    if (stack && pieces === 0) return emptyStack();
    stack = false;
    if (section === undefined && raw.trimEnd() === `${STACK_KEY}:`) {
      stack = true;
      pieces = 0;
      continue;
    }
    const header = SETUP_CHOICES.find((choice) => raw.trimEnd() === `${choice.id}:`);
    if (header && section === undefined) {
      section = header.id;
      continue;
    }
    if (section !== undefined && !/^ +skip:/.test(raw))
      return refused(`line ${line}: expected an indented skip: true or skip: false.`);
    if (section === undefined && /^\s/.test(raw))
      return refused(`line ${line}: answers are not nested; write each as key: value at the start of a line.`);
    const colon = raw.indexOf(':');
    const key = section !== undefined ? `${section}.skip` : colon === -1 ? '' : raw.slice(0, colon).trim();
    section = undefined;
    if (!KEY.test(key)) return refused(`line ${line}: expected key: value.`);
    if (seen.has(key)) return refused(`line ${line}: ${key} is given twice.`);
    seen.add(key);
    const value = scalar(raw.slice(colon + 1), line);
    if (!value.ok) return value;
    entries.push([key, value.value]);
  }
  if (section !== undefined) return refused(`${section} needs a skip flag.`);
  if (stack && pieces === 0) return emptyStack();
  return { ok: true, entries };
}

function parseJson(
  source: string,
): { ok: true; entries: [string, string | boolean][] } | { ok: false; reason: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return refused('the file is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return refused('the file must hold one object of answers.');
  }
  const entries: [string, string | boolean][] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (!KEY.test(key)) return refused('an answer key is not valid.');
    if (typeof value !== 'string' && typeof value !== 'boolean') return refused(`${key} must be text, true or false.`);
    entries.push([key, value]);
  }
  return { ok: true, entries };
}

/** Reads the value a `_FILE` key names. The message names the key and the reason, never the content. */
function readSecret(
  key: string,
  named: string,
  base: string,
): { ok: true; secret: Secret } | { ok: false; reason: string } {
  const path = isAbsolute(named) ? named : resolve(base, named);
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return refused(`${key} does not name a file.`);
    if (stat.size > MAX_SECRET_BYTES) return refused(`${key} names a file that is too large to be a key or token.`);
    const value = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
    if (value.trim() === '') return refused(`${key} names an empty file.`);
    if (/[\r\n]/.test(value))
      return refused(`${key} names a file with more than one line; it must hold the value alone.`);
    return { ok: true, secret: Secret.of(value) };
  } catch {
    return refused(`${key} names a file that cannot be read.`);
  }
}

/** Loads an answers file: the answers, and the protected values its `_FILE` keys name. */
export function loadAnswersFile(path: string): LoadedAnswers {
  let source: string;
  try {
    source = readFileSync(path, 'utf8');
  } catch {
    return refused(`The answers file ${path} cannot be read.`);
  }
  const parsed = source.trimStart().startsWith('{') ? parseJson(source) : parseLines(source);
  if (!parsed.ok) return refused(`The answers file ${path} is not usable: ${parsed.reason}`);
  const answers: Record<string, string | boolean> = {};
  const secrets = new Map<string, Secret>();
  for (const [written, value] of parsed.entries) {
    const key = currentKey(written);
    if (!key.endsWith(FILE_SUFFIX)) {
      answers[key] = value;
      continue;
    }
    const field = key.slice(0, -FILE_SUFFIX.length);
    if (typeof value !== 'string' || value === '') {
      return refused(`The answers file ${path} is not usable: ${key} must name a file.`);
    }
    const secret = readSecret(key, value, dirname(resolve(path)));
    if (!secret.ok) return refused(`The answers file ${path} is not usable: ${secret.reason}`);
    secrets.set(field, secret.secret);
  }
  // `stack: recommended` and per-piece `stack.<piece>` keys become the wizard's own answers.
  const stack = normalizeStackAnswers(answers);
  if (!stack.ok) return refused(`The answers file ${path} is not usable: ${stack.reason}`);
  return { ok: true, answers: stack.answers, secrets };
}
