// The terminal front end of the wizard, and the only file that imports `@clack/prompts` (D33). The
// plan builder, the runner and apply never see a terminal: they talk to the `WizardPrompter` this
// file implements. A `secret` field is read with the masked password prompt, so nothing typed for
// one is written to the output; the value leaves here only inside a `Secret`. The input and output
// streams can be replaced, which is how the tests read what was written.
//
// When the input is not a terminal (answers piped in, one per line) the same questions are read
// line by line: an empty line is Enter and takes the preselected answer, and the end of the input
// before the last question cancels setup with nothing created. A protected value is never read
// this way: it is typed at a terminal or named as a file, so a required one stops the run.
//
// A question reads by its label only, and each option by its plain label and what it is for
// (PANT-2740). The raw ids stay available: in the terminal list they are the dim hint of the option
// under the cursor, and over plain lines "?" lists them; an id, a label or the option's number is
// taken as the answer.
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { Secret } from '@cardea/conversation';
import { confirm, isCancel, log, multiselect, note, password, select, text } from '@clack/prompts';
import { plannedRefusal } from '../adapters/planned.js';
import { answerFor, type ChoiceOption, choiceOptions, pickableOptions, pickedOf } from '../wizard/options.js';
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

/** A question as it is shown: its label only, never its key in the answers (PANT-2741, PANT-2740). */
function label(field: PlanField): string {
  return inert(field.label);
}

/** The options of a choice field: its own, or made from its choices. */
function optionsOf(field: PlanField): ChoiceOption[] {
  return field.options ?? choiceOptions(field);
}

/** What an option is for and what it costs, on one line. */
function detail(option: ChoiceOption): string {
  return [option.about, option.note].filter((part) => part !== undefined && part !== '').join(' ');
}

/** True when some option reads differently from its id, so that "?" has something to show. */
function hasTechnicalNames(options: readonly ChoiceOption[]): boolean {
  return options.some(isTechnical);
}

/** True when an option's id differs from its label by more than case ("none" reads as "None"). */
function isTechnical(option: ChoiceOption): boolean {
  return option.label.toLowerCase() !== option.value.toLowerCase();
}

/** Hands out the lines of `input` one at a time; `undefined` once the input has ended. */
function lineReader(input: Readable): () => Promise<string | undefined> {
  const lines: string[] = [];
  let ended = false;
  let waiting: ((line: string | undefined) => void) | undefined;
  const reader = createInterface({ input, terminal: false, crlfDelay: Number.POSITIVE_INFINITY });
  // Paused between questions, so an input that never ends does not keep the process alive.
  reader.pause();
  reader.on('line', (line) => {
    if (waiting === undefined) {
      lines.push(line);
      return;
    }
    const hand = waiting;
    waiting = undefined;
    reader.pause();
    hand(line);
  });
  reader.on('close', () => {
    ended = true;
    waiting?.(undefined);
    waiting = undefined;
  });
  return () => {
    const line = lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (ended) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      waiting = resolve;
      reader.resume();
    });
  };
}

const YES = new Set(['y', 'yes', 'true']);
const NO = new Set(['n', 'no', 'false']);

/**
 * The wizard's prompter over plain lines, for an input that is not a terminal. Every question is
 * written to `output` and answered by the next line of `input`.
 */
export function createLinePrompter(streams: { input: Readable; output: Writable }): WizardPrompter {
  const next = lineReader(streams.input);
  const write = (text: string) => void streams.output.write(text);
  const read = async (): Promise<string> => {
    const line = await next();
    if (line === undefined) throw new WizardCancelled();
    write('\n');
    return line.trim();
  };
  const yesNo = async (question: string, initial: boolean, yes = 'yes', no = 'no'): Promise<boolean> => {
    for (;;) {
      write(`${question} [${inert(initial ? yes : no)}]: `);
      const line = (await read()).toLowerCase();
      if (line === '') return initial;
      if (YES.has(line) || line === yes) return true;
      if (NO.has(line) || line === no) return false;
      write(`Answer ${inert(yes)} or ${inert(no)}.\n`);
    }
  };

  /** A choice over plain lines: the options numbered, by label; "?" lists the technical names. */
  const askChoice = async (
    field: PlanField,
    initial: string | boolean | undefined,
    validate: (value: string | boolean) => string | undefined,
  ): Promise<string> => {
    const all = optionsOf(field);
    // Only the built options are numbered and can be taken; the planned ones follow, unnumbered (PANT-3021).
    const options = pickableOptions(all);
    const planned = all.filter((option) => option.planned !== undefined);
    // The same preselection as the terminal prompt: the declared one, or the first choice.
    const start = Math.max(
      0,
      options.findIndex((option) => option.value === initial),
    );
    const technical = hasTechnicalNames(options);
    write(`${label(field)}\n`);
    options.forEach((option, index) => {
      const more = detail(option);
      write(`  ${index + 1}. ${inert(option.label)}${more === '' ? '' : `: ${inert(more)}`}\n`);
    });
    for (const option of planned) {
      const more = detail(option);
      write(
        `  -  ${inert(option.label)} (planned, ${inert(option.planned?.ticket ?? '')})${more === '' ? '' : `: ${inert(more)}`}\n`,
      );
    }
    for (;;) {
      const help = technical ? 'Type a number, or ? for the technical names' : 'Type a number';
      write(`${help}${options.length === 0 ? '' : ` [${start + 1}]`}: `);
      const line = await read();
      if (line === '?' && technical) {
        write(`${options.map((option, index) => `  ${index + 1}. ${inert(option.value)}`).join('\n')}\n`);
        continue;
      }
      const named = planned.find(
        (option) => option.value === line.toLowerCase() || option.label.toLowerCase() === line.toLowerCase(),
      );
      if (named !== undefined) {
        write(`${plain([plannedRefusal(named.value) ?? 'That choice is planned, not built yet.'])}\n`);
        continue;
      }
      const value = line === '' ? options[start]?.value : answerFor(options, line);
      const problem = value === undefined ? `Choose one of the numbers 1 to ${options.length}.` : validate(value);
      if (problem === undefined && value !== undefined) return value;
      write(`${plain([problem ?? ''])}\n`);
    }
  };

  /** Tick boxes over plain lines (PANT-3395): the options numbered, answered by their numbers. */
  const askMulti = async (
    field: PlanField,
    initial: string | boolean | undefined,
    validate: (value: string | boolean) => string | undefined,
  ): Promise<string> => {
    const options = pickableOptions(optionsOf(field));
    const ticked = pickedOf(initial).filter((id) => options.some((option) => option.value === id));
    write(`${label(field)}\n`);
    options.forEach((option, index) => {
      const more = detail(option);
      const box = ticked.includes(option.value) ? '[x]' : '[ ]';
      write(`  ${index + 1}. ${box} ${inert(option.label)}${more === '' ? '' : `: ${inert(more)}`}\n`);
    });
    const start = ticked.map((id) => options.findIndex((option) => option.value === id) + 1).join(',');
    for (;;) {
      write(
        `Type the numbers you want, such as 1,2${field.required ? '' : ', or 0 for none'} [${start === '' ? '0' : start}]: `,
      );
      const line = await read();
      const typed = line === '' ? undefined : pickedOf(line.replaceAll(/\s*,\s*/g, ','));
      const picked =
        typed === undefined
          ? ticked
          : typed.length === 1 && typed[0] === '0'
            ? []
            : typed.map((one) => answerFor(options, one));
      const value = picked.every((id) => id !== undefined) ? picked.join(',') : undefined;
      const problem = value === undefined ? `Type numbers from 1 to ${options.length}.` : validate(value);
      if (problem === undefined && value !== undefined) return value;
      write(`${plain([problem ?? ''])}\n`);
    }
  };

  return {
    step(title, help) {
      write(`\n${inert(title)}\n${help === undefined ? '' : `${plain([help])}\n`}`);
    },
    say(lines) {
      if (lines.length > 0) write(`${plain(lines)}\n`);
    },
    problem(lines) {
      write(`${plain(lines)}\n`);
    },
    async ask(field, validate) {
      // A suggestion is what a person is offered; the default is what a script takes (PANT-3162).
      const initial = field.suggested ?? field.default;
      if (field.kind === 'boolean') {
        return yesNo(label(field), typeof initial === 'boolean' ? initial : true, field.labels?.yes, field.labels?.no);
      }
      if (field.kind === 'choice') return askChoice(field, initial, validate);
      if (field.kind === 'multi') return askMulti(field, initial, validate);
      const preselected = typeof initial === 'string' ? initial : '';
      for (;;) {
        write(`${label(field)}${preselected === '' ? '' : ` [${inert(preselected)}]`}: `);
        const line = await read();
        const value = line === '' ? preselected : line;
        const problem = validate(value);
        if (problem === undefined) return value;
        write(`${plain([problem])}\n`);
      }
    },
    async askSecret(field) {
      // Never read from a pipe: no line is taken, and nothing of a value can reach the output.
      write(
        `${label(field)}: a protected value is typed at a terminal or named as a file in an answers file; this input is not a terminal.\n`,
      );
      // A key that may wait (PANT-2743, PANT-3163): the wizard asks next whether it is given later.
      if (field.required && field.later === undefined) throw new WizardCancelled();
      write(`${label(field)} is left empty.\n`);
      return undefined;
    },
    confirm: (message) => yesNo(inert(message), true),
  };
}

/**
 * The wizard's prompter: the terminal one on the given streams, or on `process.stdin` and
 * `process.stdout` when none are given; over plain lines when `process.stdin` is not a terminal.
 */
export function createPrompter(streams: PromptStreams = {}): WizardPrompter {
  if (streams.input === undefined && process.stdin.isTTY !== true) {
    return createLinePrompter({ input: process.stdin, output: streams.output ?? process.stdout });
  }
  const io = { input: streams.input, output: streams.output };
  const preselected = (field: PlanField) => field.suggested ?? field.default;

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
        const all = optionsOf(field);
        const options = pickableOptions(all);
        // The option under the cursor shows what it is for, its cost, and its technical name last. The
        // planned ones follow the built ones, dimmed and skipped by the cursor (PANT-3021).
        return answered(
          await select<string>({
            ...io,
            message: label(field),
            options: [
              ...options.map((option) => {
                const more = [detail(option), isTechnical(option) ? `[${option.value}]` : '']
                  .filter((part) => part !== '')
                  .join(' ');
                return {
                  value: option.value,
                  label: inert(option.label),
                  ...(more === '' ? {} : { hint: inert(more) }),
                };
              }),
              ...all
                .filter((option) => option.planned !== undefined)
                .map((option) => ({
                  value: option.value,
                  label: inert(`${option.label} (planned, ${option.planned?.ticket ?? ''})`),
                  disabled: true,
                })),
            ],
            initialValue: options.some((option) => option.value === initial) ? String(initial) : options[0]?.value,
          }),
        );
      }
      if (field.kind === 'multi') {
        const options = pickableOptions(optionsOf(field));
        const picked = answered(
          await multiselect<string>({
            ...io,
            message: label(field),
            // What each box means is part of the box: a person ticks before moving the cursor over all of them.
            options: options.map((option) => {
              const more = detail(option);
              return { value: option.value, label: inert(`${option.label}${more === '' ? '' : ` - ${more}`}`) };
            }),
            initialValues: pickedOf(initial).filter((id) => options.some((option) => option.value === id)),
            required: field.required,
          }),
        );
        return picked.join(',');
      }
      const offered = typeof initial === 'string' ? initial : undefined;
      return answered(
        await text({
          ...io,
          message: label(field),
          placeholder: offered,
          defaultValue: offered,
          // Enter on an empty line takes what is offered, so that is what gets checked (PANT-3222).
          validate: (value) => validate(value || (offered ?? '')),
        }),
      );
    },
    async askSecret(field) {
      // A key that may wait is left empty with Enter (PANT-2743, PANT-3163); the wizard asks next whether it is given later.
      const mayWait = field.later !== undefined;
      const value = answered(
        await password({
          ...io,
          message: mayWait ? `${label(field)} ${inert('(Enter: give it later)')}` : label(field),
          validate: (typed) =>
            field.required && !mayWait && (typed ?? '') === '' ? `${field.label} is required.` : undefined,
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
