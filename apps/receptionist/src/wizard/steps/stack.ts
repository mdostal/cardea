// The wizard's fifth choice, "How it is built" (D75, s11-wizard-under-the-hood): the technical stack
// under the receptionist. It comes after the four main choices, takes the recommended set when the
// operator presses Enter or skips it, and asks each piece by hand on "choose each piece".
//
// Which section asks a piece. The voice runtime belongs to "Phone provider" and the model and memory
// to "Where it runs" while those choices are set up: they are asked there, once, and listed here as
// chosen there. Every other piece (speech to text, text to speech, embeddings, storage) belongs to
// this choice. A piece whose own choice was skipped stays skipped under the recommended set, so
// "skip for now" keeps its meaning; "choose each piece" asks it here instead.
//
// The recommended set itself is adapters/stack.ts: the one table the wizard, the docs and the
// persona simulation read.
import type { Answers } from '@cardea/conversation';
import {
  ADAPTER_NOTES,
  recommendedAdapter,
  STACK_CAPABILITIES,
  STACK_CONFLICTS,
  STACK_GROUPS,
  STORAGE_PIECE,
  stackGroupOf,
  stackPiece,
} from '../../adapters/stack.js';
import { GEMINI_LIVE_MODELS } from '../../adapters/voice-runtime/gemini-live/descriptor.js';
import { EMBEDDINGS_CAPABILITY } from '../../contracts/embeddings.js';
import { GEMINI_LIVE_RUNTIME, unsafePairReason, unsafeRuntimeReason } from '../../safety/model-runs.js';
import { ADAPTER_ANSWERS } from '../adapter-answers.js';
import { optionLabel } from '../options.js';
import type { CoreWizardStep, StackRow } from '../plan.js';
import {
  LLM_CAPABILITY,
  stackRowLine as rowLine,
  SECTION_PIECES,
  SETUP_CHOICES,
  shownAdapter as shown,
  VOICE_RUNTIME_CAPABILITY,
} from './core.js';
import { LOCAL_VOICE_ADAPTER, onPlivo, PHONE_PATH_ADAPTERS, reachesByBrowserVoice, reachesByPhone } from './reach.js';
import { STORAGE_ADAPTER_KEY } from './storage.js';

export const STACK_STEP_ID = 'choice.stack';
/** The header's one answer: true takes the recommended set (Enter, or "skip"), false chooses each piece. */
export const STACK_RECOMMENDED_KEY = 'stack.recommended';
/** The answers-file shorthand: `stack: recommended` or `stack: custom`. */
export const STACK_KEY = 'stack';
export const STACK_TITLE = 'How it is built';
export { STORAGE_PIECE };

/** Whether `capability` is one of the stack's pieces. */
export function isStackPiece(capability: string): boolean {
  return STACK_CAPABILITIES.includes(capability);
}

/** True once the operator chose "choose each piece". */
export function choosesEachPiece(answers: Answers): boolean {
  return answers[STACK_RECOMMENDED_KEY] === false;
}

/** True when the receptionist answers a phone number: the phone choice is set up and says so. */
export function answersPhone(answers: Answers): boolean {
  return answers['phone.skip'] !== true && reachesByPhone(answers);
}

/**
 * Where a piece is asked during setup: in its own section (`section`), in "How it is built"
 * (`stack`), or not at all because its own choice was skipped (`deferred`).
 */
export type PieceHome = 'section' | 'stack' | 'deferred';

export function pieceHome(capability: string, answers: Answers): PieceHome {
  if (capability === LLM_CAPABILITY && answers['where.models'] !== undefined)
    return answers['where.models'] !== 'later' ? 'section' : choosesEachPiece(answers) ? 'stack' : 'deferred';
  const section = SECTION_PIECES[capability];
  if (section !== undefined && answers[`${section}.skip`] !== true) return 'section';
  if (choosesEachPiece(answers)) return 'stack';
  return section === undefined ? 'stack' : 'deferred';
}

/** The recommended adapter of a piece for these answers (the phone decides the voice runtime and, on Plivo, the listener). */
export function recommendedFor(capability: string, answers: Answers): string | null {
  return recommendedAdapter(capability, answersPhone(answers), onPlivo(answers));
}

/** The header of the fifth choice. Enter, or "skip" in the browser, takes the recommended set. */
export function stackHeader(rows: readonly StackRow[]): CoreWizardStep {
  return {
    id: STACK_STEP_ID,
    title: STACK_TITLE,
    help: [
      // Says nobody needs to know the pieces, and no "Press Enter" in a browser (PANT-2746, f15).
      'The technical parts under the receptionist, listed for those who want to know; you do not need to understand them.',
      'Not sure? Keep the recommended set: it works as it is, and each line says what it costs. Choose each piece only to swap one you know.',
      ...rows.map((row) => `${rowLine(row)}${row.note === undefined ? '' : ` — ${row.note}`}`),
    ].join('\n'),
    fields: [
      {
        name: STACK_RECOMMENDED_KEY,
        label: 'Use the recommended set?',
        kind: 'boolean',
        required: true,
        default: true,
        labels: { yes: 'use the recommended set', no: 'choose each piece' },
      },
    ],
  };
}

/** The pieces the phone company's speech covers when it hears and speaks: the rest of the voice group. */
const CARRIER_COVERS: readonly string[] = STACK_GROUPS.filter((group) => group.id === 'voice').flatMap((group) =>
  group.pieces.map((piece) => piece.capability).filter((capability) => capability !== VOICE_RUNTIME_CAPABILITY),
);

/**
 * What a piece best left empty reads as. "None (recommended)" looked broken on a phone receptionist
 * (PANT-3162, walkthrough #12), so it says why the piece is empty. Browser voice hears and speaks
 * with its own speech provider, so without a phone those pieces are its (PANT-3321).
 */
function emptyLabel(capability: string, carrierSpeaks: boolean, browserVoice: boolean): string {
  if (!CARRIER_COVERS.includes(capability)) return 'Not needed';
  if (carrierSpeaks) return 'Handled by the phone company';
  return browserVoice ? 'Handled by browser voice' : 'Not needed';
}

/**
 * The "Listening and speaking" row when browser voice was chosen: its runtime is held beside the active
 * one (`response_rules.local_voice`), so the row names it instead of reading "Not needed" (PANT-3321).
 */
function withBrowserVoice(row: StackRow): StackRow {
  if (row.capability !== VOICE_RUNTIME_CAPABILITY || row.adapter === LOCAL_VOICE_ADAPTER || row.state === 'skipped')
    return row;
  const browser = optionLabel(`adapters.${VOICE_RUNTIME_CAPABILITY}`, LOCAL_VOICE_ADAPTER);
  return { ...row, adapterLabel: row.adapter === null ? browser : `${row.adapterLabel}; ${browser.toLowerCase()}` };
}

/**
 * The stack for these answers, one row per piece: what each piece is set to or will be, whether that
 * is the recommendation, and the section that decided it. `available` lists the adapters setup offers
 * per capability; a piece with none in this build is shown as "none", or as not needed when none is
 * what is recommended.
 */
export function stackRows(answers: Answers, available: (capability: string) => readonly string[]): StackRow[] {
  const rows = STACK_GROUPS.flatMap((group) =>
    group.pieces.map((piece): StackRow => {
      const recommended = recommendedFor(piece.capability, answers);
      const key = piece.capability === STORAGE_PIECE ? STORAGE_ADAPTER_KEY : `adapters.${piece.capability}`;
      const named = (adapter: string | null) => optionLabel(key, adapter ?? 'none');
      const base = {
        group: group.title,
        capability: piece.capability,
        label:
          piece.capability === VOICE_RUNTIME_CAPABILITY
            ? 'Listening and speaking'
            : piece.capability === EMBEDDINGS_CAPABILITY
              ? 'Finding related notes'
              : piece.label,
        recommended,
        recommendedLabel: named(recommended),
      };
      const section = SECTION_PIECES[piece.capability];
      const from =
        piece.capability === LLM_CAPABILITY && answers['where.models'] !== undefined
          ? 'Model and practice call'
          : section === undefined
            ? undefined
            : SETUP_CHOICES.find((choice) => choice.id === section)?.title;
      const answer =
        piece.capability === STORAGE_PIECE ? answers[STORAGE_ADAPTER_KEY] : answers[`adapters.${piece.capability}`];
      const home = pieceHome(piece.capability, answers);
      if (home === 'deferred')
        return { ...base, adapter: null, adapterLabel: 'not set', state: 'skipped', ...(from ? { from } : {}) };
      const ids = available(piece.capability);
      const fallback = recommended !== null && ids.includes(recommended) ? recommended : null;
      const adapter = typeof answer === 'string' && answer !== '' ? answer : fallback;
      const note = adapter === null ? undefined : ADAPTER_NOTES[adapter];
      const state = shown(adapter) === shown(recommended) ? 'recommended' : 'chosen';
      return {
        ...base,
        adapter: adapter === 'none' ? null : adapter,
        adapterLabel: named(adapter === 'none' ? null : adapter),
        state,
        ...(home === 'section' && from !== undefined ? { from } : {}),
        ...(note === undefined ? {} : { note }),
      };
    }),
  );
  const carrierSpeaks = rows.some(
    (row) => row.capability === VOICE_RUNTIME_CAPABILITY && row.adapter === PHONE_PATH_ADAPTERS.voice_runtime,
  );
  const browserVoice = reachesByBrowserVoice(answers);
  return rows.map((row) => {
    const shownRow = browserVoice ? withBrowserVoice(row) : row;
    if (row.recommended !== null || row.state === 'skipped') return shownRow;
    const empty = emptyLabel(row.capability, carrierSpeaks, browserVoice);
    return {
      ...shownRow,
      recommendedLabel: empty,
      ...(row.adapter === null && shownRow === row ? { adapterLabel: empty } : {}),
    };
  });
}

/** The adapter chosen for `capability` in these answers, `none` when none, or undefined when not answered. */
function chosenFor(capability: string, answers: Answers): string | undefined {
  const value = answers[`adapters.${capability}`];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Why `adapter`, chosen for `capability`, cannot run beside the other pieces of `context`, or
 * undefined when it can. `context` is the answers so far, over the receptionist's stored adapters
 * in a settings run.
 */
export function choiceConflict(capability: string, adapter: unknown, context: Answers): string | undefined {
  if (typeof adapter !== 'string') return undefined;
  for (const conflict of STACK_CONFLICTS) {
    if (conflict.adapter !== adapter || !adapter.startsWith(`${capability}.`)) continue;
    const other = chosenFor(conflict.capability, context);
    if (other !== undefined && conflict.with.includes(other)) {
      return `${adapter} cannot run beside ${other} (${conflict.capability}): ${conflict.reason} The earlier choice is kept.`;
    }
  }
  // A piece chosen earlier copies the key of this capability's adapter: only that adapter can serve it.
  for (const copy of copiesInUse(context)) {
    if (!copy.source.startsWith(`${capability}.`) || copy.source === adapter) continue;
    const piece = pieceLabel(capability);
    return `${copy.adapter} copies the key of ${copy.source}, so the ${piece} must be ${copy.source}; ${adapter} cannot run beside it. The earlier choice is kept.`;
  }
  // A voice runtime and model pair over its safety-run budget cannot be chosen (PANT-2786); a runtime that
  // is offered only after a pass is refused until the run is on record (PANT-2922, D82).
  if (capability === VOICE_RUNTIME_CAPABILITY) {
    const unproven = runtimeRunConflict(adapter, context);
    if (unproven !== undefined) return unproven;
    const llm = chosenFor(LLM_CAPABILITY, context);
    return llm === undefined ? undefined : safetyRunConflict(llm, { ...context, [`adapters.${capability}`]: adapter });
  }
  if (capability === LLM_CAPABILITY) return safetyRunConflict(adapter, context);
  return undefined;
}

/** The model the operator chose for an llm adapter: its `model` answer, or the typed name after "other". */
function chosenModel(llm: string, answers: Answers): string | undefined {
  const own = ownAnswers(llm, answers);
  const model = own.model === 'other' ? own.model_other : own.model;
  return typeof model === 'string' && model.trim() !== '' ? model.trim() : undefined;
}

/**
 * Why the model of `llm`, with the voice runtime of `answers`, cannot be chosen: its latest safety run
 * (src/safety/model-runs.yaml) went over the failure budget. Undefined while no model is named yet.
 */
export function safetyRunConflict(llm: string, answers: Answers): string | undefined {
  const model = chosenModel(llm, answers);
  if (model === undefined) return undefined;
  const runtime = chosenFor(VOICE_RUNTIME_CAPABILITY, answers);
  return unsafePairReason({ ...(runtime !== undefined && runtime !== 'none' ? { runtime } : {}), llm, model });
}

/**
 * Why a voice runtime that is offered only after a pass of the safety run cannot be chosen: the run of its
 * pair with its own model (the `model` answer of the adapter, else its default) is missing or over budget.
 */
export function runtimeRunConflict(adapter: string, answers: Answers): string | undefined {
  if (adapter !== GEMINI_LIVE_RUNTIME) return undefined;
  const given = ownAnswers(adapter, answers).model;
  const model = typeof given === 'string' && given.trim() !== '' ? given.trim() : GEMINI_LIVE_MODELS[0];
  return unsafeRuntimeReason(adapter, model);
}

/** A piece as the operator reads it, in a sentence. */
function pieceLabel(capability: string): string {
  return stackPiece(capability)?.label.toLowerCase() ?? capability;
}

/** One adapter's own answers, under the names it gave its fields. */
function ownAnswers(adapterId: string, answers: Answers): Answers {
  const prefix = `${adapterId}.`;
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]),
  );
}

/** The keys the stack pieces in use ask to copy: which adapter copies from which other adapter. */
function copiesInUse(context: Answers): { adapter: string; source: string }[] {
  const copies: { adapter: string; source: string }[] = [];
  for (const [adapterId, translate] of Object.entries(ADAPTER_ANSWERS)) {
    const capability = adapterId.slice(0, adapterId.indexOf('.'));
    if (!isStackPiece(capability)) continue;
    // The browser voice runtime is in use beside the phone's, held in its own block.
    const inUse =
      chosenFor(capability, context) === adapterId ||
      (adapterId === LOCAL_VOICE_ADAPTER && reachesByBrowserVoice(context));
    if (!inUse) continue;
    const translated = translate(ownAnswers(adapterId, context));
    if (!translated.ok) continue;
    for (const { from } of translated.copies ?? []) {
      copies.push({ adapter: adapterId, source: from.slice(0, from.lastIndexOf('.')) });
    }
  }
  return copies;
}

/**
 * Why an adapter of a stack piece cannot copy the key its answers ask to copy: the key belongs to an
 * adapter another piece does not use (for example LiveKit voice copying the OpenAI model key while
 * the model is a local endpoint). Undefined when every copy has its source.
 */
export function copyConflict(
  adapterId: string,
  own: Answers,
  context: Answers,
  /** The fields of the step being checked: only a copy these answers ask for is that step's problem. */
  stepFields: readonly string[],
): string | undefined {
  const capability = adapterId.slice(0, adapterId.indexOf('.'));
  if (!isStackPiece(capability)) return undefined;
  const translate = ADAPTER_ANSWERS[adapterId];
  const translated = translate?.(own);
  if (translate === undefined || translated === undefined || !translated.ok) return undefined;
  const without = translate(Object.fromEntries(Object.entries(own).filter(([name]) => !stepFields.includes(name))));
  if (!without.ok) return undefined;
  const before = new Set((without.copies ?? []).map((copy) => copy.from));
  for (const { from } of translated.copies ?? []) {
    if (before.has(from)) continue;
    const source = from.slice(0, from.lastIndexOf('.'));
    const sourceCapability = source.slice(0, source.indexOf('.'));
    const chosen = chosenFor(sourceCapability, context);
    if (chosen === source) continue;
    // Not chosen yet, and asked later: the choice there is held to this copy.
    if (chosen === undefined && isStackPiece(sourceCapability) && pieceHome(sourceCapability, context) !== 'deferred')
      continue;
    const piece = pieceLabel(sourceCapability);
    const now = chosen === undefined ? 'not set' : shown(chosen);
    return `${adapterId} copies the key of ${source}, but the ${piece} is ${now}: paste a key for ${adapterId} instead, or choose ${source} as the ${piece}.`;
  }
  return undefined;
}

/** The receptionist's stored adapters as answers, under what a settings run's answers say. */
export function withCurrent(answers: Answers, current: Readonly<Record<string, string | null>> | undefined): Answers {
  if (current === undefined) return answers;
  const stored = Object.fromEntries(
    Object.entries(current).map(([capability, id]) => [`adapters.${capability}`, id ?? 'none']),
  );
  return { ...stored, ...answers };
}

export type NormalizedStack = { ok: true; answers: Answers } | { ok: false; reason: string };

/**
 * Turns the answers-file shorthands into the wizard's own keys: `stack: recommended` (or `custom`)
 * becomes `stack.recommended`, and a per-piece key `stack.<piece>: <adapter>` becomes the piece's own
 * answer and means "choose each piece". Contradicting keys are refused, naming them.
 */
export function normalizeStackAnswers(answers: Answers): NormalizedStack {
  const out: Record<string, Answers[string]> = {};
  let recommended: boolean | undefined;
  const pieces: string[] = [];
  for (const [key, value] of Object.entries(answers)) {
    if (key === STACK_KEY) {
      if (value === 'recommended' || value === true) recommended = true;
      else if (value === 'custom' || value === 'choose' || value === false) recommended = false;
      else return { ok: false, reason: 'stack must be recommended or custom.' };
      continue;
    }
    if (key.startsWith(`${STACK_KEY}.`) && key !== STACK_RECOMMENDED_KEY) {
      const piece = key.slice(STACK_KEY.length + 1);
      if (!isStackPiece(piece)) {
        return {
          ok: false,
          reason: `${key} is not a piece of the stack; the pieces are: ${STACK_CAPABILITIES.join(', ')}.`,
        };
      }
      const target = piece === STORAGE_PIECE ? STORAGE_ADAPTER_KEY : `adapters.${piece}`;
      if (answers[target] !== undefined && answers[target] !== value) {
        return { ok: false, reason: `${key} and ${target} are both given and differ; give one.` };
      }
      out[target] = value;
      pieces.push(key);
      continue;
    }
    if (!(key in out)) out[key] = value;
  }
  const given = answers[STACK_RECOMMENDED_KEY];
  if (recommended !== undefined && given !== undefined && given !== recommended) {
    return { ok: false, reason: `${STACK_KEY} and ${STACK_RECOMMENDED_KEY} are both given and differ; give one.` };
  }
  const flag = recommended ?? (typeof given === 'boolean' ? given : undefined);
  if (pieces.length > 0) {
    if (flag === true) {
      return {
        ok: false,
        reason: `${pieces.join(', ')} choose pieces by hand, so the stack cannot also be the recommended set; leave out stack: recommended.`,
      };
    }
    out[STACK_RECOMMENDED_KEY] = false;
  } else if (flag !== undefined) {
    out[STACK_RECOMMENDED_KEY] = flag;
  }
  return { ok: true, answers: out };
}

/** The group title of a piece, for the review and the stack operation. */
export function groupTitle(capability: string): string | undefined {
  return stackGroupOf(capability)?.title;
}
