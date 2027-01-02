// `contact_check.gigradar` (PANT-4920): asks GigRadar's one contact check before a first message, and tells
// it when somebody asked Cardea to wait or said no. It runs GigRadar's MCP server from a trusted checkout, the
// same way `crm.gigradar` does, and passes only the person's email address, profile link or GigRadar id.
//
// The tools are GigRadar's `check_contact` and `hold_contact` (its docs/two-for-today.md and docs/mcp-setup.md).
// It fails closed: a tool error, a timeout or a malformed reply is `unreachable`, which every caller holds on;
// silence is never `free`. No child error, tool text or validation detail reaches a log or a caller.
import { isAbsolute } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import {
  CONTACT_CHECK_CAPABILITY,
  type ContactAnswer,
  type ContactCheck,
  type ContactHold,
  type ContactHoldResult,
  type ContactWho,
  contactAnswerSchema,
} from '../../contracts/contact-check.js';
import { connectMcpStdio, type McpClientHandle } from '../memory/mcp/client.js';

/** The GigRadar tools `contact_check.gigradar` calls. */
export const GIGRADAR_CHECK_TOOL = 'check_contact';
export const GIGRADAR_HOLD_TOOL = 'hold_contact';

const directory = z.string().trim().min(1).max(2048).refine(isAbsolute, 'Use an absolute directory path.');
const agentId = z.string().trim().min(1).max(63);
const settings = z.strictObject({ gigradar_dir: directory, agent: agentId.optional() });

const checkReply = contactAnswerSchema.extend({ personId: z.number().int().positive().optional() });

type Client = Pick<McpClientHandle, 'callTool' | 'close'>;

function whoArgs(who: ContactWho): Record<string, unknown> {
  if ('email' in who) return { email: who.email };
  if ('profileLink' in who) return { profileLink: who.profileLink };
  return { personId: who.personId };
}

async function ask(
  client: Client,
  who: ContactWho,
  agent: string | undefined,
): Promise<(ContactAnswer & { personId?: number }) | undefined> {
  const reply = await client.callTool(GIGRADAR_CHECK_TOOL, {
    ...whoArgs(who),
    ...(agent === undefined ? {} : { agent }),
  });
  if (reply.isError) return undefined;
  const parsed = checkReply.safeParse(JSON.parse(reply.text));
  if (!parsed.success) return undefined;
  return {
    state: parsed.data.state,
    until: parsed.data.until ?? null,
    ...(parsed.data.personId === undefined ? {} : { personId: parsed.data.personId }),
  };
}

export function gigRadarContactCheck(connect: () => Promise<Client>, agent?: string): ContactCheck {
  return {
    async check(who): Promise<ContactAnswer> {
      try {
        const client = await connect();
        try {
          const answer = await ask(client, who, agent);
          if (answer === undefined || answer.state === 'unreachable') return { state: 'unreachable' };
          return { state: answer.state, until: answer.until };
        } finally {
          await client.close().catch(() => {});
        }
      } catch {
        return { state: 'unreachable' };
      }
    },
    async hold(who, hold: ContactHold): Promise<ContactHoldResult> {
      try {
        const client = await connect();
        try {
          // `hold_contact` takes GigRadar's person id: look the person up first.
          const known = await ask(client, who, undefined);
          if (known === undefined) return 'unreachable';
          if (known.personId === undefined) return 'unknown_person';
          // Without an agent: what the person told the owner, which every sender then sees.
          const reply = await client.callTool(GIGRADAR_HOLD_TOOL, {
            personId: known.personId,
            what: hold.what,
            ...(hold.what === 'wait' ? { until: hold.until } : {}),
          });
          if (!reply.isError) return 'recorded';
          // Refused (a longer wait already stands, or a past date): recorded only if they are held anyway.
          const after = await ask(client, { personId: known.personId }, undefined);
          if (after === undefined) return 'unreachable';
          if (hold.what === 'no') return after.state === 'taken' ? 'recorded' : 'unreachable';
          return after.state === 'hold' || after.state === 'taken' ? 'recorded' : 'unreachable';
        } finally {
          await client.close().catch(() => {});
        }
      } catch {
        return 'unreachable';
      }
    },
  };
}

export const contactCheckGigRadar: AdapterDescriptor<typeof CONTACT_CHECK_CAPABILITY> = {
  descriptorVersion: 1,
  id: 'contact_check.gigradar',
  capability: CONTACT_CHECK_CAPABILITY,
  title: 'GigRadar',
  summary:
    'Asks GigRadar before every first message: free goes on, hold waits, taken is never written to. If GigRadar cannot be asked, the message waits.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: settings,
  secrets: [],
  wizardSteps: [
    {
      id: 'contact-check-gigradar',
      title: 'GigRadar',
      help: 'Choose only a trusted checkout. Cardea runs its server before each first message and sends only the person’s email address or profile link. When somebody asks to wait or says no, GigRadar is told.',
      fields: [
        { name: 'gigradar_dir', label: 'Absolute path to GigRadar', kind: 'text', required: true },
        { name: 'agent', label: 'Agent id set up in GigRadar (optional)', kind: 'text', required: false },
      ],
    },
  ],
  async doctor() {
    return [
      {
        level: 'ok',
        message:
          'contact_check.gigradar: GigRadar is asked before each first message; no answer holds the message. Not proven live.',
      },
    ];
  },
  async create(_scope, raw) {
    const { gigradar_dir, agent } = settings.parse(raw);
    return gigRadarContactCheck(
      () =>
        connectMcpStdio({
          command: process.execPath,
          args: ['--import', 'tsx', 'src/mcp/server.ts'],
          cwd: gigradar_dir,
          env: {},
        }),
      agent,
    );
  },
};
