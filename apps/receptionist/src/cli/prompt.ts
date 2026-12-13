// Asking a person at the terminal (f3-token-cmds): one question, one typed line.
import { createInterface } from 'node:readline/promises';

/** Asks `question` on stdout and resolves with the line typed on stdin. */
export async function askAtTerminal(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
