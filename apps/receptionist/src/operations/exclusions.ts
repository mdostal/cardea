/**
 * CLI commands that wrap no operation, each with the reason. A command missing from both the
 * registry and this list fails test/operations/thin-wrappers.test.ts. `command` is the full path
 * after `cardea`, e.g. `receptionist add`.
 */
export interface CommandExclusion {
  command: string;
  reason: string;
}

export const COMMAND_EXCLUSIONS: readonly CommandExclusion[] = [
  // s1-console-channel: a text conversation in the terminal; it has no API or MCP form.
  { command: 'talk', reason: 'interactive terminal session, not a request/response operation' },
];
