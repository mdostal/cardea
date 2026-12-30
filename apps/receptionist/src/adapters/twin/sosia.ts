// `twin.sosia` (so-21, PANT-3845): asks the owner's Sosia twin what may be said, through Sosia's door for other
// programs (`sosia mcp --as NAME`, sosia `docs/neighbours.md`). One connection per call: it opens when the call
// starts and closes when it ends, and only `twin_find` is asked, with the caller's words of the turn.
//
// The token goes to the child in `SOSIA_TOKEN`, never on its command line. Cardea never opens a twin's store or
// reads a Sosia home: `sosia_home`, when set, is only handed to the child. Sosia leaves out every private piece;
// what comes back is still checked against `twinAnswerSchema` and stripped to it. A tool error, a refusal, a
// timeout or a malformed reply is "the twin did not answer", never thrown, and no child error or tool text
// reaches a log or a caller. Tested against a fake that answers Sosia's documented shape; `docs/live-checks.yaml`
// lists the real call as not proven live.
import { isAbsolute } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import {
  parseTwinAnswer,
  TWIN_ANSWER_MAX_PIECES,
  TWIN_CAPABILITY,
  TWIN_TIMEOUT_MS,
  type Twin,
  type TwinResult,
} from '../../contracts/twin.js';
import { connectMcpStdio, type McpClientHandle } from '../memory/mcp/client.js';

/** The one Sosia tool `twin.sosia` calls. */
export const SOSIA_FIND_TOOL = 'twin_find';

/** The secret: the token Sosia showed once when the owner added Cardea as a neighbour. */
export const SOSIA_TOKEN_KEY = 'TOKEN';

const absolute = z.string().trim().min(1).max(2048).refine(isAbsolute, 'Use an absolute path.');
const settings = z.strictObject({
  /** The `sosia` program to run. */
  command: absolute,
  /** The name the owner gave Cardea in Sosia's window. */
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/)
    .default('Cardea'),
  /** Where the owner's Sosia keeps its twin, when not its own default; passed to the child only. */
  sosia_home: absolute.optional(),
});

type Client = Pick<McpClientHandle, 'callTool' | 'close'>;

/** A twin reached through `connect`, one connection per call. */
export function sosiaTwin(connect: () => Promise<Client>): Twin {
  return {
    async open() {
      const client = await connect();
      return {
        async find(question): Promise<TwinResult> {
          try {
            const reply = await client.callTool(
              SOSIA_FIND_TOOL,
              { query: question, limit: TWIN_ANSWER_MAX_PIECES },
              TWIN_TIMEOUT_MS,
            );
            if (reply.isError) return { status: 'no_answer' };
            return parseTwinAnswer(JSON.parse(reply.text));
          } catch {
            return { status: 'no_answer' };
          }
        },
        async close() {
          await client.close().catch(() => {});
        },
      };
    },
  };
}

/** The child's whole environment: the token, where to find Node, and where its twin lives. Nothing else. */
export function sosiaEnv(token: string, sosiaHome: string | undefined): Record<string, string> {
  return {
    SOSIA_TOKEN: token,
    ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
    ...(sosiaHome === undefined
      ? process.env.HOME === undefined
        ? {}
        : { HOME: process.env.HOME }
      : { SOSIA_HOME: sosiaHome }),
  };
}

export const twinSosia: AdapterDescriptor<typeof TWIN_CAPABILITY> = {
  descriptorVersion: 1,
  id: 'twin.sosia',
  capability: TWIN_CAPABILITY,
  title: 'Sosia',
  summary:
    'Before answering for the owner, asks their Sosia twin what may be said. Private pieces never come back; a slow twin means "Let me check".',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: settings,
  secrets: [{ name: SOSIA_TOKEN_KEY, purpose: 'Ask the owner’s Sosia twin as its neighbour', required: true }],
  wizardSteps: [
    {
      id: 'twin-sosia',
      title: 'Sosia',
      help: 'In Sosia’s window add Cardea as a neighbour that may find. Sosia shows its token once. Cardea sends only what the caller said, and keeps the answer for that call only.',
      fields: [
        { name: 'command', label: 'Absolute path to the sosia program', kind: 'text', required: true },
        { name: 'name', label: 'The name you gave Cardea in Sosia', kind: 'text', required: false },
        { name: SOSIA_TOKEN_KEY, label: 'The token Sosia showed', kind: 'secret', required: true },
      ],
    },
  ],
  async doctor() {
    return [
      {
        level: 'ok',
        message:
          'twin.sosia: the twin is asked per caller turn; a timeout or bad reply means "Let me check". Not proven live.',
      },
    ];
  },
  async create(scope, raw) {
    const { command, name, sosia_home } = settings.parse(raw);
    const token = await scope.secrets.get(SOSIA_TOKEN_KEY);
    if (!token) throw new Error('Missing Sosia token.');
    return sosiaTwin(() =>
      connectMcpStdio({ command, args: ['mcp', '--as', name], env: sosiaEnv(token.reveal(), sosia_home) }),
    );
  },
};
