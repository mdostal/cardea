import { z } from 'zod';
import { bridgeWizard, SIGNING_KEY } from '../../adapters/channel/dm-bridge.js';
import { normaliseProfile } from '../../adapters/channel/linkedin-paste.js';
import { INBOUND_TEXT_CAP } from '../../channels/text/limits.js';
import { untrusted } from '../../control/untrusted.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';
import { recordIdField } from './records.js';
import { oneOutput, toRow } from './replies.js';

function service(ctx: OperationContext) {
  if (!ctx.services.linkedin) throw new RefusedOperationError('LinkedIn paste is unavailable.');
  return ctx.services.linkedin;
}

const paste = z.strictObject({
  slug: slugField,
  profile: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => !!normaliseProfile(value), 'Use a linkedin.com/in/ profile address.'),
  name: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(INBOUND_TEXT_CAP),
});
const result = oneOutput.extend({ name: untrusted(z.string(), { source: 'party' }) });
const mark = z.strictObject({ slug: slugField, id: recordIdField });
const write = {
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
} as const;

export const linkedinPasteOperation: Operation<typeof paste, typeof result> = {
  ...write,
  name: 'linkedin.paste',
  description: 'Draft a held reply to a pasted LinkedIn message. Send manually.',
  input: paste,
  output: result,
  async handler(ctx, { slug, ...message }) {
    return { name: message.name, reply: toRow(await service(ctx).paste(ctx.home, slug, message)) };
  },
};

export const linkedinMarkSentOperation: Operation<typeof mark, typeof oneOutput> = {
  ...write,
  name: 'linkedin.mark_sent',
  description: 'Record that the operator sent a held direct reply by hand.',
  input: mark,
  output: oneOutput,
  async handler(ctx, { slug, id }) {
    return { reply: toRow(await service(ctx).markSent(ctx.home, slug, id)) };
  },
};

const setup = z.strictObject({ slug: slugField, mode: z.enum(['connect', 'disconnect']) });
const configured = z.strictObject({ enabled: z.boolean() });
const configureText = ({ slug, mode }: z.infer<typeof setup>): string =>
  mode === 'connect'
    ? `Let ${slug} read and answer LinkedIn messages, through the bridge on this machine.`
    : `Disconnect ${slug} from LinkedIn messages.`;

export const dmConfigure: Operation<typeof setup, typeof configured> = {
  ...write,
  name: 'dm.configure',
  description: 'Connect, rotate or disconnect a signed local DM reader at the terminal.',
  scopes: ['admin'],
  class: 'approval_required',
  input: setup,
  output: configured,
  approvalSummary: byName(configureText),
  confirm: {
    required: () => true,
    scriptable: false,
    describe: configureText,
  },
  terminalHelp: ({ mode }) => (mode === 'connect' ? bridgeWizard.help : undefined),
  terminalSecrets: ({ mode }) =>
    mode === 'connect'
      ? [{ name: SIGNING_KEY, label: bridgeWizard.fields[0]?.label ?? 'Signing key', required: true }]
      : [],
  async handler(ctx, { slug, mode }) {
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt')
      throw new RefusedOperationError('Confirm DM setup at the terminal.');
    await service(ctx).configure(ctx.home, slug, ctx.secrets?.get(SIGNING_KEY), mode === 'disconnect');
    return { enabled: mode === 'connect' };
  },
};
const message = z.strictObject({
  slug: slugField,
  source: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  sender: z.string().min(1).max(2048).regex(/^\S+$/),
  name: z
    .string()
    .min(1)
    .max(128)
    .refine((s) => !!s.trim()),
  text: z
    .string()
    .min(1)
    .max(INBOUND_TEXT_CAP)
    .refine((s) => !!s.trim()),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  timestamp: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export const dmIntake: Operation<typeof message, typeof oneOutput> = {
  ...write,
  name: 'dm.intake',
  description: 'Accept a signed direct message from a local reader and hold the reply for manual sending.',
  surfaces: { cli: false, api: true, mcp: false },
  input: message,
  output: oneOutput,
  async handler(ctx, { slug, ...input }) {
    return { reply: toRow(await service(ctx).intake(ctx.home, slug, input)) };
  },
};
