import { createGmail } from '../../../../src/adapters/channel/gmail/descriptor.js';
import type { Autonomy } from '../../../../src/channels/autonomy.js';
import type { ChannelContext } from '../../../../src/channels/kind.js';
import { TEXT_LIMIT_DEFAULTS } from '../../../../src/channels/text/limits.js';
import type { OutreachCheck } from '../../../../src/contracts/outreach.js';
import { mailboxReplies } from '../../../../src/replies/mailbox.js';
import { stayOut } from '../../../../src/replies/outreach.js';
import { listHeldReplies } from '../../../../src/replies/store.js';
import { listThreadOwners, threadOwners } from '../../../../src/threads/owners.js';
import { TEXT_SALT, textRig } from '../../../channels/text/rig.js';
import { fakeGmail, intervals, settings } from '../../../support/fake-gmail.js';

export async function mailRig(
  configure?: (fake: ReturnType<typeof fakeGmail>['fake']) => void,
  overrides = {},
  tool?: OutreachCheck,
  opts: {
    audience?: 'guests' | 'operator_only';
    /** The connection's mode now (PANT-2940); by default it follows the audience. */
    autonomy?: () => Autonomy;
    /** The leak guard on a mail about to be sent; none by default, so nothing is sent. */
    outbound?: ChannelContext['outbound'];
    before?: (rig: Awaited<ReturnType<typeof textRig>>) => Promise<void>;
  } = {},
) {
  const channelId = 'channel.gmail';
  const rig = await textRig({ channelId, audience: opts.audience ?? 'guests' });
  await opts.before?.(rig);
  const { fake, scope, kv } = fakeGmail();
  configure?.(fake);
  const time = intervals();
  const channel = await createGmail(
    scope,
    { ...settings, ...overrides },
    {
      salt: TEXT_SALT,
      clock: rig.time.clock,
      limits: () => TEXT_LIMIT_DEFAULTS,
      resolveContact: (id) => id,
      audience: () => rig.audience.now,
      stayOut: (person, thread) => stayOut(rig.store, channelId, thread, person, async () => tool),
      mailbox: mailboxReplies(rig.store, channelId, 7),
      threads: threadOwners(rig.store, channelId),
      events: { bus: rig.bus, scopeId: rig.slug, channelId },
      onError: (e) => void rig.errors.push(e),
      ...(opts.autonomy === undefined ? {} : { autonomy: opts.autonomy }),
      ...(opts.outbound === undefined ? {} : { outbound: opts.outbound }),
    },
    { fetchImpl: fake.fetchImpl },
    time.wait,
  );
  const stop = new AbortController();
  const done = channel.run(rig.host, stop.signal);
  await time.first;
  return {
    ...rig,
    fake,
    kv,
    channel,
    advance: time.advance,
    replies: () => listHeldReplies(rig.store),
    owners: () => listThreadOwners(rig.store),
    async close() {
      stop.abort();
      await done;
      await channel.dispose();
      await rig.close();
    },
  };
}
