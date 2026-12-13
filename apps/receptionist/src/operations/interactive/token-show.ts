// `cardea token show [--scope operator|read|mcp] [--header-file <path>]` (f3-token-cmds, B3.16;
// f6b-scopes-tokens, B6b.27). It prints a token, so it is not an operation and has no API or MCP
// form; it is listed in operations/exclusions.ts.
// Trust rule: the token goes to a terminal only after the person there types a confirmation, or to a
// private header file outside any git work tree; never to a redirected stdout, a log or an error.

import { resolveHome } from '../../home/resolve.js';
import { readOperatorToken, readTokenRecord, type TokenScopeName, writeHeaderFile } from '../../home/token.js';

/** The sentence a person types before the token is printed. */
export const SHOW_SENTENCE = 'show the operator token';

export interface TokenShowIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  /** Asks a question at the terminal and resolves with the typed line. */
  ask?(question: string): Promise<string>;
  write(text: string): void;
}

function parseScope(raw: string | undefined): TokenScopeName {
  if (raw === undefined || raw === 'operator') return 'operator';
  if (raw === 'read' || raw === 'mcp') return raw;
  throw new Error(`Unknown token scope ${JSON.stringify(raw)}; use operator, read, or mcp.`);
}

export async function runTokenShow(
  opts: { home?: string; headerFile?: string; scope?: string },
  io: TokenShowIo,
): Promise<void> {
  const scope = parseScope(opts.scope);
  const home = resolveHome({ flag: opts.home, env: io.env });
  const readSecret = () => (scope === 'operator' ? readOperatorToken(home) : readTokenRecord(home, scope));
  const label = scope === 'operator' ? 'operator' : scope;

  if (opts.headerFile !== undefined) {
    writeHeaderFile(opts.headerFile, readSecret());
    io.write(
      `Wrote the ${label} token as an Authorization header to ${opts.headerFile} (mode 0600).\n` +
        `Use it with: curl -H @${opts.headerFile} <operator URL>/api/v1/status\n`,
    );
    return;
  }
  if (!io.isTerminal || io.ask === undefined) {
    throw new Error(
      `Refusing to print the ${label} token: standard output is not a terminal, so the token could end up in a file or a log. ` +
        'Run `cardea token show --header-file <path>` and pass the file to curl as -H @<path>.',
    );
  }
  const token = readSecret();
  const sentence = scope === 'operator' ? SHOW_SENTENCE : `show the ${scope} token`;
  const answer = await io.ask(`Type "${sentence}" to print the ${label} token: `);
  if (answer.trim() !== sentence) throw new Error('Cancelled; the token was not printed.');
  io.write(`${token.reveal()}\n`);
}
