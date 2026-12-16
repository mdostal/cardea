import { createGmail } from '../../../../src/adapters/channel/gmail/descriptor.js';
import { TEXT_LIMIT_DEFAULTS } from '../../../../src/channels/text/limits.js';
import type { OutreachCheck } from '../../../../src/contracts/outreach.js';
import { mailboxReplies } from '../../../../src/replies/mailbox.js';
import { stayOut } from '../../../../src/replies/outreach.js';
import { listHeldReplies } from '../../../../src/replies/store.js';
import { TEXT_SALT, type TextRigOptions, textRig } from '../../../channels/text/rig.js';
import { fakeGmail, intervals, settings } from '../../../support/fake-gmail.js';

export async function mailRig(
  configure?: (fake: ReturnType<typeof fakeGmail>['fake']) => void,
  overrides = {},
  tool?: OutreachCheck,
  options: Omit<TextRigOptions, 'channelId'> = {},
) {
  const rig = await textRig({ ...options, channelId: 'channel.gmail' });
  const { fake, scope } = fakeGmail();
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
      stayOut: (person, thread) => stayOut(rig.store, 'channel.gmail', thread, person, async () => tool),
      mailbox: mailboxReplies(rig.store, 'channel.gmail', 7),
      onError: (e) => void rig.errors.push(e),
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
    advance: time.advance,
    replies: () => listHeldReplies(rig.store),
    async close() {
      stop.abort();
      await done;
      await channel.dispose();
      await rig.close();
    },
  };
}
