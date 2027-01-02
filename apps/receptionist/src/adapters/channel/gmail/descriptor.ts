import type { Scope } from '@cardea/conversation';
import { z } from 'zod';
import type { ChannelContext, MessageChannelDescriptor } from '../../../channels/kind.js';
import { runTextChannel, type TextChannel } from '../../../channels/text/runner.js';
import { emitSafely } from '../../../events/bus.js';
import { GOOGLE_CLIENT_SECRET } from '../../calendar/google/settings.js';
import type { GoogleLimits } from '../../calendar/google/tokens.js';
import { googleClientGuide } from '../../provider-guides.js';
import { gmailApi } from './api.js';
import { gmailChannel, type MailApi, type MailboxContext } from './channel.js';
import { GMAIL, GMAIL_GRANT, GmailSettings, gmailStep, type MailSettings } from './settings.js';

export const gmailDescriptor: MessageChannelDescriptor<'channel'> = {
  descriptorVersion: 1,
  id: GMAIL,
  capability: 'channel',
  channelKind: 'message',
  title: 'Gmail',
  identity: { kind: 'email', normalise: (value) => z.email().parse(value.trim().toLowerCase()) },
  summary:
    'Read mail from one or more accounts, prepare held replies as Gmail drafts, and send one you approve when the connection allows it.',
  firstParty: true,
  needsStorage: true,
  settingsVersion: 1,
  settingsSchema: GmailSettings,
  secrets: [
    { name: GOOGLE_CLIENT_SECRET, purpose: 'Google Desktop client secret', required: true, receptionistOnly: true },
    {
      name: GMAIL_GRANT,
      purpose: "Gmail permission granted on Google's consent page",
      required: true,
      receptionistOnly: true,
    },
  ],
  guide: googleClientGuide({ api: 'Gmail API', secretField: GOOGLE_CLIENT_SECRET }),
  wizardSteps: [gmailStep],
  async doctor(ctx) {
    const ready = (await ctx.hasSecret(GOOGLE_CLIENT_SECRET)) && (await ctx.hasSecret(GMAIL_GRANT));
    return ready
      ? [{ level: 'ok', message: 'Gmail credentials present.' }]
      : [
          {
            level: 'fail',
            message: 'Gmail credentials missing.',
            fix: 'Connect Gmail again: approve it under Approvals in the browser, or at the terminal.',
          },
        ];
  },
  create: createGmail,
};
export async function createGmail(
  scope: Scope,
  settings: unknown,
  ctx?: ChannelContext,
  limits: GoogleLimits = {},
  wait?: MailboxContext['wait'],
) {
  if (!ctx?.mailbox || !scope.storage) throw new Error('Gmail requires mailbox storage');
  if (!ctx.stayOut) throw new Error('Gmail requires an outreach guard');
  const stop = new AbortController();
  const s = GmailSettings.parse(settings);
  return runMailbox(scope.storage, s, ctx, stop, gmailApi(scope, s, stop.signal, limits), wait);
}

export function runMailbox(
  storage: NonNullable<Scope['storage']>,
  s: MailSettings,
  ctx: ChannelContext,
  stop: AbortController,
  api: MailApi,
  wait?: MailboxContext['wait'],
) {
  if (!ctx.mailbox || !ctx.stayOut) throw new Error('Mail requires storage and an outreach guard');
  let runner: TextChannel;
  const events = ctx.events;
  const triage = ctx.triage;
  const mail = gmailChannel(api, storage, s, {
    ...ctx,
    wait,
    mailbox: ctx.mailbox,
    stayOut: ctx.stayOut,
    resume: (id) => runner.resumeHeldReply?.(id),
    settled: () => runner.settled(),
    mismatch(sessionId) {
      if (events)
        emitSafely(events.bus, {
          type: 'inbound.handoff_mismatch',
          scopeId: events.scopeId,
          sessionId,
          channel: { id: events.channelId, kind: 'message' },
          data: { field: 'owner' },
        });
    },
    announce(sessionId, change) {
      if (events === undefined) return;
      emitSafely(events.bus, {
        type: 'thread.owner_changed',
        scopeId: events.scopeId,
        sessionId,
        channel: { id: events.channelId, kind: 'message' },
        data: change,
      });
    },
    sent(sessionId, held, automatic) {
      if (events === undefined) return;
      emitSafely(events.bus, {
        type: 'reply.sent',
        scopeId: events.scopeId,
        sessionId,
        channel: { id: events.channelId, kind: 'message' },
        data: { replyId: held, approval: automatic ? 'earned' : 'operator' },
      });
    },
    gap: () =>
      ctx.onError(
        new Error(
          api.namespace
            ? 'IMAP UID validity changed; a gap is noted'
            : 'Gmail history expired; reading resumed from the newest mail and a gap is noted',
        ),
      ),
    ...(triage === undefined
      ? {}
      : {
          inbound: {
            vet: (message) => triage.vet(message),
            async record(vetted, sessionId, routed) {
              await triage.record(vetted, {
                routed,
                ...(events === undefined || sessionId === undefined
                  ? {}
                  : {
                      session: {
                        scopeId: events.scopeId,
                        sessionId,
                        channel: { id: events.channelId, kind: 'message' },
                      },
                      publish: (event) => emitSafely(events.bus, event),
                    }),
              });
            },
          },
        }),
  });
  // Runner notices, takeover lines and generic approvals cannot create mail; an approved draft is
  // sent only through `sendHeld`.
  runner = runTextChannel(
    {
      ...mail.parts,
      async deliver() {
        throw new Error(api.namespace ? 'Manage drafts in your mail client' : 'Manage drafts in Gmail');
      },
    },
    {
      ...ctx,
      repliesHold: () => true,
      onHoldReply: mail.hold,
      // Mail is dated when it reached the mailbox, not when the next look found it.
      ...(ctx.record === undefined
        ? {}
        : {
            record: {
              ...ctx.record,
              heard: async (line) => ctx.record?.heard({ ...line, at: mail.receivedAt(line.ref) ?? line.at }),
            },
          }),
      observe: (event) => mail.observing(event.messageRef),
      beginWith: (event) => mail.beginning(event.messageRef),
      taken: (event, sessionId, contactId) => {
        mail.taken(event, sessionId, contactId);
        ctx?.taken?.(event, sessionId, contactId);
      },
    },
  );
  return {
    ...runner,
    /** Sends one held draft the operator approved, when the connection's mode sends on approval (PANT-2940). */
    sendHeld: mail.sendHeld,
    /** Writes a draft Cardea kept into the mailbox, after a yes on a connection that only drafts (s46-approve). */
    writeHeld: mail.writeHeld,
    /** The held draft as Gmail holds it, and its send once Human Review approved exactly that (PANT-3807). */
    heldDraft: mail.heldDraft,
    sendApproved: mail.sendApproved,
    /** Prepares a new mail as a held draft for a dispatch (PANT-2939); never sends it. */
    compose: mail.compose,
    /** The mail with one address, for the check before sending (s46-gmail). */
    ...(api.search === undefined ? {} : { searchMail: api.search }),
    /** The whole mailbox, old mail included, for `mail.search` and `mail.thread` (PANT-5010). */
    ...(api.find === undefined || api.open === undefined ? {} : { findMail: { find: api.find, open: api.open } }),
    /** Sends the operator's daily brief to this mailbox's own address only (PANT-3340). */
    toSelf: mail.toSelf,
    async run(host: Parameters<TextChannel['run']>[0], signal: AbortSignal) {
      signal.addEventListener('abort', () => stop.abort(), { once: true });
      await runner.run(host, signal);
    },
    async dispose() {
      stop.abort();
      await runner.dispose();
    },
  };
}
