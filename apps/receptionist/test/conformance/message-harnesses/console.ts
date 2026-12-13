// The console channel for the message channel conformance suite: its typed lines are the platform.
// The console has no own or automated posts and no edits; a person is whoever types.
import { CONSOLE_THREAD, createConsoleChannel } from '../../../src/channels/console/adapter.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

/** Lines typed into the console, as an async iterable that waits for the next one. */
function typedLines() {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  const lines: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
          return { done: false, value: queue.shift() as string };
        },
      };
    },
  };
  return {
    lines,
    type(line: string) {
      queue.push(line);
      wake?.();
      wake = undefined;
    },
  };
}

export const harness: MessageHarnessFile = {
  id: 'channel.console',
  async create() {
    const typed = typedLines();
    const written: string[] = [];
    const channel = createConsoleChannel({
      salt: 'salt-console-harness-0001',
      callerLabel: 'console',
      lines: typed.lines,
      write: (line) => void written.push(line),
      timers: { setInterval: () => 0, clearInterval: () => {} },
    });
    return {
      parts: channel,
      thread: { id: CONSOLE_THREAD },
      async person(text) {
        typed.type(text);
        return undefined;
      },
      // The console prints a reply as one rendered line; the harness reads the text back out of it.
      delivered: () => written.map((line) => line.replace(/^receptionist: /, '')),
      dispose: () => channel.dispose(),
    };
  },
};
