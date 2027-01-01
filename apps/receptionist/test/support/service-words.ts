// Words for tests that watch what a stand-in shell was asked. They name the service manager's commands and
// files through the builders in src/service-manager and never spell them, so the wording lives in one place:
// test/service-manager/commands.test.ts pins the exact text of every builder once, and test/support/fake-host.ts
// is the one stand-in that reads that text as a real host would.
import { dirname } from 'node:path';
import {
  lingerState,
  startAgainWhenGone,
  timerUnits,
  unitFilePath,
  userService,
} from '../../src/service-manager/index.js';

/** A command as one line, the way most stand-ins write their calls down. */
export const asLine = (argv: readonly string[]): string => argv.join(' ');

const TOOL = userService.reload()[0] ?? '';
const HELPER = startAgainWhenGone('x', 0, 0).slice(0, 2);

const starts = (command: readonly string[] | string, words: readonly string[]): boolean =>
  typeof command === 'string'
    ? command === asLine(words) || command.startsWith(`${asLine(words)} `)
    : words.every((word, at) => command[at] === word);

/** Whether a command (an argument list, or its line) goes to the user's service manager. */
export const toServiceManager = (command: readonly string[] | string): boolean => starts(command, [TOOL]);

/** Whether a text (a line, or a whole shell script) names the service manager's tool anywhere. */
export const namesServiceManager = (text: string): boolean => text.includes(TOOL);

/** Whether a shell script has a command to the user's service manager in it. */
export const hasServiceLine = (script: string): boolean =>
  script.includes(`${asLine(userService.reload().slice(0, 2))} `);

/** Whether a command asks if the user's services start at boot without a login. */
export const asksLinger = (argv: readonly string[]): boolean => asLine(argv) === asLine(lingerState());

/** Whether a command makes the helper unit that starts Cardea again once a process is gone. */
export const makesStartAgainHelper = (command: readonly string[] | string): boolean => starts(command, HELPER);

/** The commands about one unit a test may ask for by name. */
export type UnitVerb = 'start' | 'stop' | 'restart' | 'disableNow' | 'enable' | 'isActive' | 'isEnabled';

/** Whether a written-down line is one of these commands, about any unit. */
export const isUnitCommand = (line: string, ...verbs: UnitVerb[]): boolean =>
  verbs.some((verb) => line.startsWith(asLine(userService[verb](''))));

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const aboutAnyUnit = (verb: UnitVerb): RegExp =>
  new RegExp(escaped(asLine(userService[verb]('\u0001'))).replace('\u0001', '(\\S+)'), 'g');

/**
 * A shell script with its user-service lines played by a stand-in: each question whether a unit runs prints
 * `active`, and each stop and start is handed to `seen` and does nothing.
 */
export function playServiceLines(script: string, seen: (verb: 'stop' | 'start', unit: string) => void): string {
  const played = (verb: 'stop' | 'start') => (_: string, unit: string) => {
    seen(verb, unit);
    return 'true';
  };
  return script
    .replace(aboutAnyUnit('isActive'), 'echo active')
    .replace(aboutAnyUnit('stop'), played('stop'))
    .replace(aboutAnyUnit('start'), played('start'));
}

/** The folders of unit files, below the config folder. */
export const UNIT_FOLDER = dirname(unitFilePath.service('x'));
export const QUADLET_FOLDER = dirname(unitFilePath.container('x'));

/** The hourly update timer's file, which is the same for every home. */
export const HOURLY_TIMER = timerUnits('', '', '', undefined, '').timer;
