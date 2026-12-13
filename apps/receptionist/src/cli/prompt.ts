// The terminal front end of the wizard, and the only file that imports `@clack/prompts` (D33). The
// plan builder, the runner and apply never see a terminal: they talk to the `WizardPrompter` this
// file implements. A `secret` field is read with the masked password prompt, so nothing typed for
// one is written to the output; the value leaves here only inside a `Secret`. The input and output
// streams can be replaced, which is how the tests read what was written.
import type { Readable, Writable } from 'node:stream';
import { Secret } from '@cardea/conversation';
import { confirm, isCancel, log, note, password, select, text } from '@clack/prompts';
import type { PlanField } from '../wizard/plan.js';
import { WizardCancelled, type WizardPrompter } from '../wizard/runner.js';
import { inert } from './output.js';

export interface PromptStreams {
  input?: Readable;
  output?: Writable;
}

/** Each line made inert: text the operator typed earlier cannot move the cursor or fake a line. */
function plain(lines: readonly string[]): string {
  return lines
    .flatMap((line) => line.split('\n'))
    .map(inert)
    .join('\n');
}

function answered<T>(value: T): Exclude<T, symbol> {
  if (isCancel(value)) throw new WizardCancelled();
  return value as Exclude<T, symbol>;
}

function label(field: PlanField): string {
  return inert(`${field.label} (${field.name})`);
}

/** The wizard's prompter on a terminal: `process.stdin` and `process.stdout` unless streams are given. */
export function createPrompter(streams: PromptStreams = {}): WizardPrompter {
  const io = { input: streams.input, output: streams.output };
  const preselected = (field: PlanField) => field.default ?? field.suggested;

  return {
    step(title, help) {
      if (help === undefined) log.step(inert(title), io);
      else note(plain([help]), inert(title), io);
    },
    say(lines) {
      if (lines.length > 0) log.message(plain(lines), io);
    },
    problem(lines) {
      log.error(plain(lines), io);
    },
    async ask(field, validate) {
      const initial = preselected(field);
      if (field.kind === 'boolean') {
        return answered(
          await confirm({
            ...io,
            message: label(field),
            active: field.labels?.yes ?? 'yes',
            inactive: field.labels?.no ?? 'no',
            initialValue: typeof initial === 'boolean' ? initial : true,
          }),
        );
      }
      if (field.kind === 'choice') {
        const choices = field.choices ?? [];
        return answered(
          await select<string>({
            ...io,
            message: label(field),
            options: choices.map((choice) => ({ value: choice, label: inert(choice) })),
            initialValue: typeof initial === 'string' && choices.includes(initial) ? initial : choices[0],
          }),
        );
      }
      return answered(
        await text({
          ...io,
          message: label(field),
          initialValue: typeof initial === 'string' ? initial : undefined,
          validate: (value) => validate(value ?? ''),
        }),
      );
    },
    async askSecret(field) {
      const value = answered(
        await password({
          ...io,
          message: label(field),
          validate: (typed) => (field.required && (typed ?? '') === '' ? `${field.name} is required.` : undefined),
        }),
      );
      return value === undefined || value === '' ? undefined : Secret.of(value);
    },
    async confirm(message) {
      return answered(await confirm({ ...io, message: inert(message), initialValue: true }));
    },
  };
}

/**
 * Asks one line at the terminal and resolves with what was typed; a cancel (Ctrl-C) resolves with
 * ''. cli/main.ts gives it to commands as `CliRuntime.ask`, e.g. for a typed confirmation sentence.
 */
export async function askAtTerminal(question: string, streams: PromptStreams = {}): Promise<string> {
  const value = await text({ input: streams.input, output: streams.output, message: inert(question.trim()) });
  return isCancel(value) ? '' : (value ?? '');
}
