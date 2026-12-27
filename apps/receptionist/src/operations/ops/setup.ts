// What `init` and `receptionist.add` share: their input is the setup answers document (R0.16).
// The three identity answers are checked by their own field schemas; every other key is an answer
// of the wizard's plan (the type, the recording choice, an adapter choice, an adapter's own field)
// and is checked by the plan itself, which refuses a key that is not one of its questions. A
// protected value is never an answer: the plan refuses one given inline.
import type { Answers } from '@cardea/conversation';
import { z } from 'zod';
import type { CommandOptionSpec } from '../commander.js';
import { readOnPage } from '../context.js';
import type { OperationContext, OperationSetup, SetupNotes, SetupRequest } from '../types.js';

/** The wizard's answer that keeps no call audio, for a setup nobody was asked about recording in (PANT-3394). */
export const NOT_RECORDED = Object.freeze({ 'recording.audio_default': false });

/** The flags every setup command takes, each mapped to its key in the answers document. No flag takes a protected value. */
export const SETUP_OPTIONS: readonly CommandOptionSpec[] = [
  { flags: '--brand <name>', field: 'brand', description: 'the name callers hear' },
  { flags: '--blurb <text>', field: 'blurb', description: 'a note for yourself on what the receptionist is for' },
  { flags: '--type <type>', field: 'type', description: 'the kind of receptionist (default: the first type)' },
  { flags: '--record-audio', field: 'recording.audio_default', description: 'record call audio; callers are told' },
  { flags: '--no-record-audio', field: 'recording.audio_default', description: 'do not record call audio' },
];

/** One answer: text, a choice or true/false. */
export const answerValue = z.union([z.string().max(2000), z.boolean()]);

/** What a setup run reports besides what it created; left out when no setup ran. */
export const setupNotes = {
  unavailable: z.array(z.string()).optional(),
  problems: z.array(z.string()).optional(),
  // The phone path, when the answers asked for one: ready, or pending with the command that retries it.
  phone: z.enum(['ready', 'pending']).optional(),
  phone_notes: z.array(z.string()).optional(),
  // Where it runs: the service installed, the move waiting for approval, the model's check call.
  where_notes: z.array(z.string()).optional(),
  // A calendar chosen in the browser: the pending approval it became (D41). Never its link.
  calendar_approval: z.string().optional(),
  calendar_notes: z.array(z.string()).optional(),
  // Every role made in this run and who does it, the main one first (PANT-3395).
  roles: z
    .array(
      z.strictObject({
        slug: z.string(),
        role: z.string(),
        assistants: z.array(z.string()),
        key_commands: z.array(z.string()),
      }),
    )
    .optional(),
};

/** The notes of a result, as output fields. */
export function notesOf(result: SetupNotes): {
  unavailable?: string[];
  problems?: string[];
  phone?: 'ready' | 'pending';
  phone_notes?: string[];
  where_notes?: string[];
  calendar_approval?: string;
  calendar_notes?: string[];
  roles?: { slug: string; role: string; assistants: string[]; key_commands: string[] }[];
} {
  return {
    ...(result.unavailable ? { unavailable: [...result.unavailable] } : {}),
    ...(result.problems ? { problems: [...result.problems] } : {}),
    ...(result.phone ? { phone: result.phone.state, phone_notes: [...result.phone.lines] } : {}),
    ...(result.where ? { where_notes: [...result.where] } : {}),
    ...(result.calendar
      ? {
          ...(result.calendar.approval === undefined ? {} : { calendar_approval: result.calendar.approval }),
          calendar_notes: [...result.calendar.lines],
        }
      : {}),
    ...(result.made
      ? {
          roles: result.made.map(({ slug, role, assistants, keyCommands }) => ({
            slug,
            role,
            assistants: [...assistants],
            key_commands: [...keyCommands],
          })),
        }
      : {}),
  };
}

/** The request a setup handler passes to its service: the answers, who runs it and what was typed. */
export function setupRequest(ctx: OperationContext, answers: Answers): SetupRequest {
  return {
    answers,
    ...((ctx.requestedVia ?? ctx.via) === 'cli' ? {} : { keysLater: true }),
    by: {
      actor: ctx.actor,
      via: ctx.via,
      // Approving a request from the API or MCP is not reading the review: it does not count as one.
      ...(ctx.confirmedVia !== undefined && ctx.requestedVia === undefined ? { confirmedVia: ctx.confirmedVia } : {}),
      ...(ctx.approvalId === undefined ? {} : { approved: true }),
      ...(readOnPage(ctx) ? { onPage: true } : {}),
    },
    // An approved request ran without the keys, which were never part of it.
    ...(ctx.approvalId === undefined ? {} : { keysLater: true }),
    ...(ctx.secrets ? { secrets: ctx.secrets } : {}),
  };
}

/** The answers that are always a person's own words, whatever they say. */
const OWN_WORDS: ReadonlySet<string> = new Set(['slug', 'receptionist', 'brand', 'blurb']);

/**
 * One answer as the plan reads it. An AI client often writes a yes or no as the text "true" or "false"
 * (PANT-3396); no choice of the plan is spelled so, and a yes/no question takes only the real value.
 */
export function answerAsGiven(key: string, value: string | boolean): string | boolean {
  if (OWN_WORDS.has(key)) return value;
  return value === 'true' ? true : value === 'false' ? false : value;
}

function answersOnly(input: Readonly<Record<string, unknown>>): Record<string, string | boolean> {
  const answers: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' || typeof value === 'boolean') answers[key] = answerAsGiven(key, value);
  }
  return answers;
}

/** An operation whose input keys are the answers keys. */
export const plainSetup: OperationSetup = { answers: answersOnly, input: (answers) => answersOnly(answers) };

/** An operation that takes one answer under another input name (`init` calls the slug `receptionist`). */
export function renamedSetup(inputKey: string, answerKey: string): OperationSetup {
  const rename = (record: Readonly<Record<string, unknown>>, from: string, to: string) => {
    const { [from]: moved, ...rest } = answersOnly(record);
    return moved === undefined ? rest : { ...rest, [to]: moved };
  };
  return {
    answers: (input) => rename(input, inputKey, answerKey),
    input: (answers) => rename(answers, answerKey, inputKey),
  };
}
