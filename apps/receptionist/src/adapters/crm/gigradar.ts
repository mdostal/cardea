// `crm.gigradar` (s21-crm-gigradar, PANT-3406, D87): asks GigRadar for a suggested outcome and rating for one
// person or domain. It runs GigRadar's MCP server from a trusted checkout, the same way `contacts_sink.gigradar`
// does, and passes only the email address, its domain and the booking's event type.
//
// The read tool lives in GigRadar's own repository (plan decision 5, PROPOSED D119). This build is tested
// against a fake that follows the agreed shape (`crmAnswerSchema`); `docs/live-checks.yaml` lists the real
// call as not proven live. A tool error, a timeout or a malformed reply is "CRM did not answer", never thrown,
// and no child error, tool text or validation detail reaches a log or a caller.
import { isAbsolute } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { CRM_CAPABILITY, type Crm, type CrmResult, crmAnswerSchema } from '../../contracts/crm.js';
import { connectMcpStdio, type McpClientHandle } from '../memory/mcp/client.js';

/** The GigRadar tool `crm.gigradar` calls. */
export const GIGRADAR_SUGGEST_TOOL = 'suggest_cardea_rating';

const directory = z.string().trim().min(1).max(2048).refine(isAbsolute, 'Use an absolute directory path.');
const settings = z.strictObject({ gigradar_dir: directory });

export function gigRadarCrm(connect: () => Promise<Pick<McpClientHandle, 'callTool' | 'close'>>): Crm {
  return {
    async suggest(query): Promise<CrmResult> {
      try {
        const client = await connect();
        try {
          const reply = await client.callTool(GIGRADAR_SUGGEST_TOOL, {
            email: query.email,
            domain: query.domain,
            event_type: query.eventType,
          });
          if (reply.isError) return { status: 'no_answer' };
          const parsed = crmAnswerSchema.safeParse(JSON.parse(reply.text));
          return parsed.success ? { status: 'answered', answer: parsed.data } : { status: 'no_answer' };
        } finally {
          await client.close().catch(() => {});
        }
      } catch {
        return { status: 'no_answer' };
      }
    },
  };
}

export const crmGigRadar: AdapterDescriptor<typeof CRM_CAPABILITY> = {
  descriptorVersion: 1,
  id: 'crm.gigradar',
  capability: CRM_CAPABILITY,
  title: 'GigRadar',
  summary:
    'Asks GigRadar for a suggested rating and outcome per booking or mail thread. It adds at most your cap to the rating and never names an inside role.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: settings,
  secrets: [],
  wizardSteps: [
    {
      id: 'crm-gigradar',
      title: 'GigRadar',
      help: 'Choose only a trusted checkout. Cardea runs GigRadar’s own program from it to ask about one booker at a time, and sends only their email address, its domain and the event type.',
      fields: [{ name: 'gigradar_dir', label: 'Absolute path to GigRadar', kind: 'text', required: true }],
    },
  ],
  async doctor() {
    return [
      {
        level: 'ok',
        message:
          'crm.gigradar: GigRadar is asked per booker; a timeout or bad reply counts as "CRM did not answer". Not proven live.',
      },
    ];
  },
  async create(_scope, raw) {
    const { gigradar_dir } = settings.parse(raw);
    return gigRadarCrm(() =>
      connectMcpStdio({
        command: process.execPath,
        args: ['--import', 'tsx', 'src/mcp/server.ts'],
        cwd: gigradar_dir,
        env: {},
      }),
    );
  },
};
