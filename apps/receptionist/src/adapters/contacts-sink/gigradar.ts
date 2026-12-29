// PANT-2760. Only the approved meeting outbox path offers meetings. Keep all person
// writes in Rolodex. GigRadar's people argument would itself upsert a person.
import { isAbsolute } from 'node:path';
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { type ContactsSink, idempotencyKey } from '../../contracts/contacts-sink.js';
import { connectMcpStdio, type McpClientHandle } from '../memory/mcp/client.js';
import { contactsSinkRolodex, rolodexSettingsSchema } from './rolodex.js';

const directory = z.string().trim().min(1).max(2048).refine(isAbsolute, 'Use an absolute directory path.');
const settings = rolodexSettingsSchema.extend({ gigradar_dir: directory });
const receipt = z.object({ id: z.number().int().positive(), sourceRef: z.string() });

class GigRadarFailed extends Error {
  override readonly name = 'GigRadarFailed';
}

export function withGigRadar(
  rolodex: ContactsSink,
  connect: () => Promise<Pick<McpClientHandle, 'callTool' | 'close'>>,
): ContactsSink {
  return {
    ...rolodex,
    async propose(proposal) {
      const result = await rolodex.propose(proposal);
      const { source, cardeaContactId } = proposal;
      if (source.kind !== 'meeting' || result.status === 'not_kept') return result;

      // The same key survives a lost reply, a restart and edits to untrusted fields.
      const key = idempotencyKey(source, cardeaContactId);
      try {
        const client = await connect();
        try {
          const reply = await client.callTool('record_networking_opportunity', {
            source_ref: key,
            kind: 'event',
            platform: 'cardea',
            title: 'Cardea meeting follow-up',
            date: source.at,
          });
          if (reply.isError || receipt.parse(JSON.parse(reply.text)).sourceRef !== key) throw new GigRadarFailed();
        } finally {
          await client.close();
        }
      } catch {
        // Never forward child errors, tool text or validation details to logs or callers.
        throw new GigRadarFailed('GigRadar did not confirm the meeting opportunity. Retry the outbox row.');
      }
      return result;
    },
  };
}

export const contactsSinkGigRadar: AdapterDescriptor<'contacts_sink'> = {
  ...contactsSinkRolodex,
  id: 'contacts_sink.gigradar',
  title: 'Rolodex with GigRadar',
  summary: 'Offers people to Rolodex and records approved meeting opportunities in GigRadar.',
  settingsSchema: settings,
  wizardSteps: [
    ...contactsSinkRolodex.wizardSteps,
    {
      id: 'contacts-sink-gigradar',
      title: 'GigRadar',
      help: 'Choose only a trusted checkout. Cardea runs GigRadar’s own program from it when you send a meeting contact.',
      fields: [{ name: 'gigradar_dir', label: 'Absolute path to GigRadar', kind: 'text', required: true }],
    },
  ],
  async create(scope, raw) {
    const { gigradar_dir, ...book } = settings.parse(raw);
    const rolodex = (await contactsSinkRolodex.create(scope, book)) as ContactsSink;
    return withGigRadar(rolodex, () =>
      connectMcpStdio({
        command: process.execPath,
        args: ['--import', 'tsx', 'src/mcp/server.ts'],
        cwd: gigradar_dir,
        env: {},
      }),
    );
  },
};
