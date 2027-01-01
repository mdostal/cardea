// The answers file (R0.5, R0.16, B6.4, B6.13 to B6.15): the answers of a scripted run, behind
// `--answers <file>`. The file is untrusted text and is read strictly: the `yaml` package parses it
// as a document, a walk over the parser's tokens refuses tags, anchors and aliases, and a duplicate
// or unknown key is refused; every refusal names the line and column, or the field.
//
// A protected value is never in the file. A `secret` field is answered only by `<field>_FILE`, the
// path of a private file holding the value: a regular file, not a symlink, mode 0600 (nothing for
// group or others), outside any git work tree and no larger than SECRET_FILE_MAX_BYTES. A relative
// path is read from the answers file's directory. A value that looks like a key or token in any
// other field is refused too. Setup never raises `may_respond`.
//
// Nested mappings are a shorthand for dotted keys: `adapters: { memory: memory.builtin }` is the field
// `adapters.memory`, and `numbers.twilio: { country: US }` is `numbers.twilio.country`.
import { closeSync, constants, existsSync, fstatSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { type Answers, type Registry, Secret } from '@cardea/conversation';
import { isMap, isScalar, isSeq, LineCounter, type Node, Parser, parseDocument, type YAMLMap } from 'yaml';
import { STACK_CAPABILITIES } from '../adapters/stack.js';
import { type AccessHost, checkAccess, defaultAccessHost, icaclsFix, openNoFollow } from '../home/access.js';
import {
  type AnswerValue,
  adapterChoiceKey,
  adapterFieldKey,
  buildWizardPlan,
  fieldProblem,
  NO_ADAPTER,
  type PlanField,
  SECRET_PROVIDED,
  setupAdapters,
  type WizardPlanOptions,
} from './plan.js';
import { answersRulesStep, answersStep } from './steps/answers.js';
import { joinMeetingsStep } from './steps/calendar.js';
import { CONTEXT_ASKS_NOW_STEP, CONTEXT_ASKS_STEP } from './steps/context-asks.js';
import {
  choiceHeader,
  IDENTITY_STEP,
  isSetupCapability,
  presetOf,
  SETUP_CHOICES,
  setupGroup,
  TYPE_STEP,
} from './steps/core.js';
import { integrationsStep, moreIntegrationsStep } from './steps/integrations.js';
import { ADDRESS_STEP, ADDRESS_URL_STEP } from './steps/operator-address.js';
import { EXISTING_NUMBERS_STEP, PHONE_NUMBER_STEP, PUBLIC_ADDRESS_STEP } from './steps/phone.js';
import { REACH_STEP } from './steps/reach.js';
import { RECORDING_STEP } from './steps/recording.js';
import { normalizeRoleAnswers, roleAnswerFields } from './steps/roles.js';
import { ROOM_SOUND_STEP } from './steps/room-sound.js';
import { FORWARD_TARGET_STEP, SCREENING_STEP } from './steps/screening.js';
import { soundStep } from './steps/sound.js';
import {
  isStackPiece,
  normalizeStackAnswers,
  STACK_KEY,
  STACK_RECOMMENDED_KEY,
  STORAGE_PIECE,
  stackHeader,
} from './steps/stack.js';
import { STORAGE_ADAPTER_KEY, STORAGE_STEP } from './steps/storage.js';
import { TALK_FIRST_STEP } from './steps/talk-first.js';
import { THINKING_FIELD } from './steps/thinking.js';
import { MODELS_STEP } from './steps/where.js';
import { isTokenShaped } from './token-shape.js';

export { isTokenShaped };

/** The largest file a `*_FILE` reference may name: a single key or token fits many times over. */
export const SECRET_FILE_MAX_BYTES = 64 * 1024;

/** The suffix that turns a protected field's name into the key of its file reference. */
export const FILE_REFERENCE_SUFFIX = '_FILE';

/** The answers of a scripted run, and the protected values read from the files the answers name. */
export interface LoadedAnswers {
  /** Plain answers only: a protected field is never in here, not even as a marker. */
  answers: Answers;
  /** The protected values, keyed by their field (without `_FILE`), for `runWizard`'s `secrets`. */
  secrets: ReadonlyMap<string, Secret>;
}

/** Why an answers file was refused. The message names the file and the position or the field, never a value. */
export class AnswersFileError extends Error {
  readonly field: string | undefined;

  constructor(source: string, reason: string, at: { field?: string; position?: Position } = {}) {
    const where = at.position === undefined ? source : `${source}:${at.position.line}:${at.position.col}`;
    super(`${where}: ${reason}`);
    this.name = 'AnswersFileError';
    this.field = at.field;
  }
}

interface Position {
  line: number;
  col: number;
}

/** The setting setup never raises: responding is turned on by a person, after setup. */
const MAY_RESPOND = /(^|\.)may_respond$/;

/** Every key an answers file may hold: the wizard's own fields and those of every registered adapter. */
function knownFields(registry: Registry): Map<string, PlanField> {
  const fields = new Map<string, PlanField>();
  // The integrations checklist's boxes (PANT-3161): one per integration this build can connect.
  const integrations = registry.capabilities.filter(
    (capability) =>
      isSetupCapability(capability) &&
      setupGroup(capability) === 'integrations' &&
      !isStackPiece(capability) &&
      setupAdapters(registry, capability).length > 0,
  );
  for (const step of [
    integrationsStep(integrations, {}),
    moreIntegrationsStep(integrations, {}),
    joinMeetingsStep(false),
    IDENTITY_STEP,
    TYPE_STEP,
    TALK_FIRST_STEP,
    ...SETUP_CHOICES.map((choice) => choiceHeader(choice)),
    stackHeader([]),
    STORAGE_STEP,
    SCREENING_STEP,
    FORWARD_TARGET_STEP,
    answersStep(),
    answersRulesStep(),
    soundStep({}),
    CONTEXT_ASKS_NOW_STEP,
    CONTEXT_ASKS_STEP,
    RECORDING_STEP,
    ROOM_SOUND_STEP,
    REACH_STEP,
    PHONE_NUMBER_STEP,
    EXISTING_NUMBERS_STEP,
    PUBLIC_ADDRESS_STEP,
    ADDRESS_STEP,
    ADDRESS_URL_STEP,
    // Asked no more since PANT-3459; an answers file that still gives it keeps working.
    MODELS_STEP,
  ]) {
    for (const field of step.fields) fields.set(field.name, field);
  }
  fields.set(THINKING_FIELD.name, THINKING_FIELD);
  // The assistants and roles, and the keys older files name them by (PANT-3395).
  for (const field of roleAnswerFields()) fields.set(field.name, field);
  // Protected values always go to the local secrets file: `secrets` is not a choice setup offers.
  for (const capability of registry.capabilities.filter(isSetupCapability)) {
    const adapters = setupAdapters(registry, capability);
    if (adapters.length === 0) continue;
    // Every adapter and "none": whether a type requires the capability is checked by the run.
    const name = adapterChoiceKey(capability);
    const choices = [...adapters.map((adapter) => adapter.id), NO_ADAPTER];
    fields.set(name, { name, label: `Adapter for ${capability}`, kind: 'choice', required: true, choices });
    for (const adapter of adapters) {
      for (const step of adapter.wizardSteps) {
        for (const field of step.fields) {
          const key = adapterFieldKey(adapter.id, field.name);
          fields.set(key, { ...field, name: key });
        }
      }
    }
  }
  // "How it is built": `stack: recommended` (or custom), and one `stack.<piece>` key per piece.
  fields.set(STACK_KEY, {
    name: STACK_KEY,
    label: 'How it is built',
    kind: 'choice',
    required: false,
    choices: ['recommended', 'custom'],
  });
  for (const piece of STACK_CAPABILITIES) {
    const target = fields.get(piece === STORAGE_PIECE ? STORAGE_ADAPTER_KEY : adapterChoiceKey(piece));
    const name = `${STACK_KEY}.${piece}`;
    if (target !== undefined && name !== STACK_RECOMMENDED_KEY) fields.set(name, { ...target, name });
  }
  return fields;
}

interface Entry {
  key: string;
  value: AnswerValue;
  position: Position;
}

/**
 * Reads and checks an answers file. Throws `AnswersFileError` naming the position or the field on
 * the first problem; relative `*_FILE` paths are read from the answers file's directory.
 */
export function loadAnswersFile(path: string, registry: Registry): LoadedAnswers {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new AnswersFileError(path, `cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'}).`);
  }
  return parseAnswers(text, { source: path, baseDir: dirname(resolve(path)), registry });
}

/** `loadAnswersFile` over text already read. `source` names the file in messages. */
export function parseAnswers(
  text: string,
  opts: {
    source: string;
    baseDir: string;
    registry: Registry;
    mnemosyneSpaces?: boolean;
    /** Who may open a `*_FILE` target, on Windows; tests inject it (PANT-3727). */
    access?: AccessHost;
  },
): LoadedAnswers {
  const { source } = opts;
  const entries = readEntries(text, source);
  const fields = knownFields(opts.registry);
  const answers: Record<string, AnswerValue> = {};
  const references: Entry[] = [];

  for (const entry of entries) {
    const { key, value, position } = entry;
    if (MAY_RESPOND.test(key)) {
      if (value === false) continue;
      throw new AnswersFileError(
        source,
        `${key} cannot be set by an answers file or --yes. A new receptionist never responds on its own; turn responding on yourself after setup.`,
        { field: key, position },
      );
    }
    const target = key.endsWith(FILE_REFERENCE_SUFFIX)
      ? fields.get(key.slice(0, -FILE_REFERENCE_SUFFIX.length))
      : undefined;
    if (target?.kind === 'secret') {
      references.push(entry);
      continue;
    }
    const field = fields.get(key);
    if (field === undefined) throw new AnswersFileError(source, `unknown key ${key}.`, { field: key, position });
    if (field.kind === 'secret') {
      throw new AnswersFileError(source, fieldProblem(field, 'inline') ?? '', { field: key, position });
    }
    if (typeof value === 'string' && isTokenShaped(value)) {
      throw new AnswersFileError(
        source,
        `${key} looks like a key or token. Protected values are never written in an answers file; name a file holding one as <field>${FILE_REFERENCE_SUFFIX}.`,
        { field: key, position },
      );
    }
    const problem = value === '' ? undefined : fieldProblem(field, value);
    if (problem !== undefined) throw new AnswersFileError(source, problem, { field: key, position });
    answers[key] = value;
  }

  // `stack: recommended` and per-piece `stack.<piece>` keys become the wizard's own answers.
  const stack = normalizeStackAnswers(answers);
  if (!stack.ok) throw new AnswersFileError(source, stack.reason, { field: STACK_KEY });
  const roles = normalizeRoleAnswers(stack.answers);
  if (!roles.ok) throw new AnswersFileError(source, roles.reason);
  for (const key of Object.keys(answers)) delete answers[key];
  Object.assign(answers, roles.answers);

  const secrets = new Map<string, Secret>();
  for (const { key, value, position } of references) {
    const name = key.slice(0, -FILE_REFERENCE_SUFFIX.length);
    if (answers[name] !== undefined || secrets.has(name)) {
      throw new AnswersFileError(source, `${name} is given twice.`, { field: key, position });
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new AnswersFileError(source, `${key} must be the path of a file.`, { field: key, position });
    }
    const target = isAbsolute(value) ? value : resolve(opts.baseDir, value);
    secrets.set(name, readSecretFile(source, key, target, position, opts.access));
  }

  checkRequired(source, opts.registry, answers, secrets, {
    scripted: true,
    mnemosyneSpaces: opts.mnemosyneSpaces === true,
  });
  return { answers, secrets };
}

/** Parses the document, refuses what a strict answers file may not hold and flattens it to dotted keys. */
function readEntries(text: string, source: string): Entry[] {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, strict: true, uniqueKeys: true });
  const at = (offset: number): Position => lines.linePos(offset);
  // Tags, anchors and aliases are found in the parser's tokens, where each one has its own position.
  const [refused] = refusedTokens([...new Parser().parse(text)]);
  if (refused !== undefined) {
    throw new AnswersFileError(source, `${REFUSED_TOKENS[refused.type]} is not allowed in an answers file.`, {
      position: at(refused.offset),
    });
  }
  const [error] = [...doc.errors, ...doc.warnings];
  if (error !== undefined) throw new AnswersFileError(source, error.message, { position: at(error.pos[0]) });

  if (doc.contents === null) return [];
  if (!isMap(doc.contents)) {
    throw new AnswersFileError(source, 'the answers file must be a mapping of keys to answers.', {
      position: at(doc.contents.range?.[0] ?? 0),
    });
  }
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const walk = (map: YAMLMap, prefix: string) => {
    for (const pair of map.items) {
      const keyNode = pair.key as Node;
      const position = at(keyNode.range?.[0] ?? 0);
      if (!isScalar(keyNode) || typeof keyNode.value !== 'string' || keyNode.value === '') {
        throw new AnswersFileError(source, 'every key must be plain text.', { position });
      }
      const key = prefix === '' ? keyNode.value : `${prefix}.${keyNode.value}`;
      const value = pair.value as Node | null;
      if (isMap(value)) {
        walk(value, key);
        continue;
      }
      if (seen.has(key)) throw new AnswersFileError(source, `${key} is given twice.`, { field: key, position });
      seen.add(key);
      if (isSeq(value) || (value !== null && !isScalar(value))) {
        throw new AnswersFileError(source, `${key} must be text, true or false.`, {
          field: key,
          position: at(value?.range?.[0] ?? keyNode.range?.[0] ?? 0),
        });
      }
      entries.push({ key, value: scalarAnswer(value?.value), position });
    }
  };
  walk(doc.contents, '');
  return entries;
}

const REFUSED_TOKENS: Readonly<Record<string, string>> = { tag: 'a tag', anchor: 'an anchor', alias: 'an alias' };

/**
 * Parses `text` with the answers file's strict rules (tags, anchors and aliases refused, duplicate
 * keys refused) and returns the plain value it holds. Other strict files (the knowledge import) read
 * through this, so they share one safe YAML reading. Throws `AnswersFileError` naming the position.
 */
export function parseStrictYaml(text: string, source: string): unknown {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, strict: true, uniqueKeys: true });
  const at = (offset: number): Position => lines.linePos(offset);
  const [refused] = refusedTokens([...new Parser().parse(text)]);
  if (refused !== undefined) {
    throw new AnswersFileError(source, `${REFUSED_TOKENS[refused.type]} is not allowed in this file.`, {
      position: at(refused.offset),
    });
  }
  const [error] = [...doc.errors, ...doc.warnings];
  if (error !== undefined) throw new AnswersFileError(source, error.message, { position: at(error.pos[0]) });
  return doc.toJS({ maxAliasCount: 0 });
}

/** Every tag, anchor and alias token in a parsed token tree, in source order. */
function refusedTokens(
  tree: unknown,
  found: { type: string; offset: number }[] = [],
): { type: string; offset: number }[] {
  if (Array.isArray(tree)) {
    for (const item of tree) refusedTokens(item, found);
  } else if (typeof tree === 'object' && tree !== null) {
    const token = tree as { type?: unknown; offset?: unknown };
    if (typeof token.type === 'string' && token.type in REFUSED_TOKENS && typeof token.offset === 'number') {
      found.push({ type: token.type, offset: token.offset });
    }
    for (const value of Object.values(tree)) refusedTokens(value, found);
  }
  return found.sort((a, b) => a.offset - b.offset);
}

function scalarAnswer(value: unknown): AnswerValue {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  return String(value);
}

/** Opens the file a `*_FILE` reference names, refusing it unless it is fit to hold a protected value. */
function readSecretFile(
  source: string,
  key: string,
  path: string,
  position: Position,
  access: AccessHost = defaultAccessHost(),
): Secret {
  const refuse = (reason: string) =>
    new AnswersFileError(source, `${key}: ${path} ${reason}`, { field: key, position });
  let link: ReturnType<typeof lstatSync>;
  try {
    link = lstatSync(path);
  } catch {
    throw refuse('does not exist.');
  }
  if (link.isSymbolicLink()) throw refuse('is a symbolic link; name the file itself.');
  if (!link.isFile()) throw refuse('is not a regular file.');
  // Opened without following a link that replaced the file since the check, and checked again on the open file.
  let fd: number;
  try {
    fd = openNoFollow(path, constants.O_RDONLY);
  } catch (error) {
    throw refuse(`cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'}).`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.ino !== link.ino || stat.dev !== link.dev) throw refuse('changed while it was read.');
    if (access.platform === 'win32') {
      // Windows reports every file as 0666; who may open it is its access list (PANT-3727).
      let verdict: ReturnType<typeof checkAccess>[number] | undefined;
      try {
        [verdict] = checkAccess([path], access);
      } catch (error) {
        throw refuse(`cannot be checked for who may open it (${(error as Error).message}).`);
      }
      if (verdict === undefined || !verdict.ok) {
        const why = verdict?.why ?? 'Windows did not report who may open it';
        throw refuse(`is not private (${why}); run ${icaclsFix(path, access.currentUserSid(), 'file')}.`);
      }
    } else if ((stat.mode & 0o077) !== 0) {
      const mode = (stat.mode & 0o777).toString(8).padStart(4, '0');
      throw refuse(`is readable by group or others (mode ${mode}); run chmod 600 on it.`);
    }
    if (stat.size > SECRET_FILE_MAX_BYTES) throw refuse(`is larger than ${SECRET_FILE_MAX_BYTES} bytes.`);
    if (insideGitWorkTree(realpathSync(path))) {
      throw refuse('is inside a git work tree; keep protected values outside any repository.');
    }
    const value = readFileSync(fd, 'utf8').replace(/\r?\n$/, '');
    if (value.trim() === '') throw refuse('is empty.');
    return Secret.of(value);
  } finally {
    closeSync(fd);
  }
}

function insideGitWorkTree(file: string): boolean {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * Refuses a file that leaves a required field of its plan without an answer: what a scripted run
 * would stop on, reported before anything else is done. Declared defaults count as answers.
 */
function checkRequired(
  source: string,
  registry: Registry,
  given: Answers,
  secrets: ReadonlyMap<string, Secret>,
  options: WizardPlanOptions,
): void {
  const answers: Record<string, AnswerValue> = { ...given };
  for (const name of secrets.keys()) answers[name] = SECRET_PROVIDED;
  // A default can choose an adapter, which adds that adapter's steps: fill until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const step of buildWizardPlan(registry, presetOf(answers), answers, undefined, options).steps) {
      for (const field of step.fields) {
        if (answers[field.name] !== undefined || field.default === undefined) continue;
        answers[field.name] = field.default;
        changed = true;
      }
    }
  }
  for (const step of buildWizardPlan(registry, presetOf(answers), answers, undefined, options).steps) {
    for (const field of step.fields) {
      const value = answers[field.name];
      if (!field.required || (value !== undefined && value !== '')) continue;
      const how =
        field.kind === 'secret'
          ? `name a file holding it as ${field.name}${FILE_REFERENCE_SUFFIX}`
          : 'the answers file does not give it';
      throw new AnswersFileError(source, `${field.name} is required (${field.label}): ${how}.`, { field: field.name });
    }
  }
}
