import type { Scope } from '@cardea/conversation';
import { ImapFlow } from 'imapflow';
import { z } from 'zod';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runMailbox } from '../gmail/descriptor.js';
import { GmailSettings } from '../gmail/settings.js';
import { imapApi } from './api.js';

const password = 'IMAP_PASSWORD';
const folder = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\r\n\0]+$/);
export const ImapSettings = GmailSettings.omit({ client_id: true })
  .extend({
    host: z.hostname(),
    port: z.number().int().min(1).max(65535).default(993),
    address: z.email(),
    label: folder.default('INBOX'),
    drafts: folder.default('Drafts'),
    sent: folder.default('Sent'),
    // Never assume an arbitrary mailbox strips forged Authentication-Results.
    auth_server: GmailSettings.shape.auth_server.unwrap().or(z.literal('')).default(''),
  })
  .refine((s) => new Set([s.label, s.drafts, s.sent].map((f) => f.toLowerCase())).size === 3, 'Use distinct folders');
export type ImapConfig = z.infer<typeof ImapSettings>;

export const imapDescriptor: MessageChannelDescriptor<'channel'> = {
  descriptorVersion: 1,
  id: 'channel.imap',
  capability: 'channel',
  channelKind: 'message',
  title: 'IMAP',
  summary: 'Read mail over TLS and leave replies in Drafts for you to send.',
  identity: { kind: 'email', normalise: (value) => z.email().parse(value.trim().toLowerCase()) },
  firstParty: true,
  needsStorage: true,
  settingsVersion: 1,
  settingsSchema: ImapSettings,
  secrets: [{ name: password, purpose: 'IMAP app password', required: true, receptionistOnly: true }],
  wizardSteps: [
    {
      id: 'imap',
      title: 'IMAP mailbox',
      help: 'Set host, address (also your login), operator and organisation in channel settings. Use implicit TLS (port 993 by default). Check the folder names label (INBOX), drafts (Drafts) and sent (Sent): Cardea works only from the label folder, but looks for mail with a person in all folders before it writes to them, over a second connection and without marking anything as read. Enter the app password here. Your model provider reads handled mail. Start in observe mode. With guest replies enabled, review and send drafts yourself in your mail client.',
      fields: [{ name: password, label: 'IMAP app password', kind: 'secret', required: true }],
    },
  ],
  async doctor(ctx) {
    return (await ctx.hasSecret(password))
      ? [{ level: 'ok', message: 'IMAP password present.' }]
      : [{ level: 'fail', message: 'IMAP password missing.', fix: 'Connect IMAP in the terminal.' }];
  },
  async create(scope: Scope, settings: unknown, ctx?: ChannelContext) {
    if (!scope.storage || !ctx) throw new Error('IMAP requires mailbox storage');
    const s = ImapSettings.parse(settings);
    const secret = await scope.secrets.get(password);
    if (!secret) throw new Error('Missing IMAP password');
    const stop = new AbortController();
    const api = imapApi(
      s,
      () =>
        new ImapFlow({
          host: s.host,
          port: s.port,
          secure: true,
          logger: false,
          disableAutoIdle: true,
          auth: { user: s.address, pass: secret.reveal() },
        }),
    );
    stop.signal.addEventListener('abort', () => api.close?.(), { once: true });
    const {
      sendHeld: _sendHeld,
      compose: _compose,
      toSelf: _toSelf,
      ...runner
    } = runMailbox(scope.storage, s, ctx, stop, api);
    return runner;
  },
};
