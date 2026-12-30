import { createGmail } from '../../../../src/adapters/channel/gmail/descriptor.js';
import type { Autonomy } from '../../../../src/channels/autonomy.js';
import type { ChannelContext } from '../../../../src/channels/kind.js';
import { TEXT_LIMIT_DEFAULTS } from '../../../../src/channels/text/limits.js';
import type { ConversationHost } from '../../../../src/contracts/index.js';
import type { OutreachCheck } from '../../../../src/contracts/outreach.js';
import { channelRecord } from '../../../../src/outgoing/channel.js';
import { createGate, gateOf } from '../../../../src/outgoing/gate.js';
import { serveMailbox } from '../../../../src/outgoing/mailboxes.js';
import { mailboxReplies } from '../../../../src/replies/mailbox.js';
import { stayOut } from '../../../../src/replies/outreach.js';
import { listHeldReplies } from '../../../../src/replies/store.js';
import { readSettings } from '../../../../src/settings/service.js';
import { ensureContactSalt } from '../../../../src/store/contact-salt.js';
import type { Store } from '../../../../src/store/sqlite.js';
import { listThreadOwners, threadOwners } from '../../../../src/threads/owners.js';
import type { MailTriage } from '../../../../src/triage/mail.js';
import { TEXT_SALT, type TextRigOptions, textRig } from '../../../channels/text/rig.js';
import { fakeGmail, intervals, settings } from '../../../support/fake-gmail.js';

export async function mailRig(
  configure?: (fake: ReturnType<typeof fakeGmail>['fake']) => void,
  overrides = {},
  tool?: OutreachCheck,
  opts: Pick<TextRigOptions, 'config' | 'answer' | 'audience' | 'ownSalt'> & {
    /** The connection's mode now (PANT-2940); by default it follows the audience. */
    autonomy?: () => Autonomy;
    /** The leak guard on a mail about to be sent; none by default, so nothing is sent. */
    outbound?: ChannelContext['outbound'];
    before?: (rig: Awaited<ReturnType<typeof textRig>>) => Promise<void>;
    /** Inbound triage over the rig's store, under the connection's key (PANT-2985); none by default. */
    triage?: (store: Store, connection: string) => MailTriage;
    /** Told of each message that arrives in a thread (PANT-2939). */
    dispatch?: ChannelContext['dispatch'];
    /** Told of each message's sender and text, for a mailed one-page summary (PANT-3540). */
    onePager?: ChannelContext['onePager'];
    /** What the operator is told. */
    tell?: ChannelContext['tell'];
    /** The connection stands in the receptionist's settings, so its mail is searched before sending (s46-gmail). */
    connected?: boolean;
  } = {},
) {
  const channelId = 'channel.gmail';
  const rig = await textRig({ ...opts, channelId });
  if (opts.connected) {
    const { document } = await readSettings(rig.store);
    await rig.store.run('insert into settings (singleton, document, updated_at) values (1, ?, ?)', [
      JSON.stringify({ ...document, channels: [{ id: channelId, settings, audience: 'guests' }] }),
      new Date(0).toISOString(),
    ]);
  }
  await opts.before?.(rig);
  const salt = opts.ownSalt === true ? await ensureContactSalt(rig.store) : TEXT_SALT;
  const { fake, scope, kv } = fakeGmail();
  configure?.(fake);
  const time = intervals();
  const channel = await createGmail(
    scope,
    { ...settings, ...overrides },
    {
      salt,
      clock: rig.time.clock,
      limits: () => TEXT_LIMIT_DEFAULTS,
      resolveContact: (id) => id,
      audience: () => rig.audience.now,
      stayOut: (person, thread) => stayOut(rig.store, channelId, thread, person, async () => tool),
      gate: gateOf(
        createGate(rig.store, {
          salt,
          now: () => rig.time.clock.now(),
          ...(opts.tell === undefined ? {} : { tell: opts.tell }),
        }),
        channelId,
      ),
      record: channelRecord(rig.store, salt, channelId),
      mailbox: mailboxReplies(rig.store, channelId, 7),
      threads: threadOwners(rig.store, channelId),
      ...(opts.triage === undefined ? {} : { triage: opts.triage(rig.store, channelId) }),
      events: { bus: rig.bus, scopeId: rig.slug, channelId },
      onError: (e) => void rig.errors.push(e),
      ...(opts.autonomy === undefined ? {} : { autonomy: opts.autonomy }),
      ...(opts.outbound === undefined ? {} : { outbound: opts.outbound }),
      ...(opts.dispatch === undefined ? {} : { dispatch: opts.dispatch }),
      ...(opts.onePager === undefined ? {} : { onePager: opts.onePager }),
      ...(opts.tell === undefined ? {} : { tell: opts.tell }),
    },
    { fetchImpl: fake.fetchImpl },
    time.wait,
  );
  const closeMail = channel.searchMail && serveMailbox(rig.store, channelId, channel.searchMail);
  // What each session was begun with, as the channel handed it to the host.
  const begun: Parameters<ConversationHost['begin']>[0][] = [];
  const host: ConversationHost = {
    begin(init) {
      begun.push(init);
      return rig.host.begin(init);
    },
  };
  const stop = new AbortController();
  const done = channel.run(host, stop.signal);
  await time.first;
  return {
    ...rig,
    salt,
    fake,
    kv,
    channel,
    advance: time.advance,
    begun,
    replies: () => listHeldReplies(rig.store),
    owners: () => listThreadOwners(rig.store),
    async close() {
      stop.abort();
      await done;
      // The home may be gone by now.
      await closeMail?.().catch(() => {});
      await channel.dispose();
      await rig.close();
    },
  };
}
