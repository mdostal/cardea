// Three deliberately broken text adapters (c4-channel-message-contract, C4.13): each breaks one rule of
// the message contract, so the conformance suite must fail the case named for that fault and no other.
// They wrap the scripted adapter; they live outside `message-harnesses/` so the runner does not
// expect them to pass.

import { scriptedTextChannel } from '../../src/channels/text/scripted.js';
import type { InboundEvent, InboundSink, MessageChannelParts } from '../../src/contracts/index.js';
import { permitFor } from '../support/permits.js';
import { MESSAGE_CASES, type MessageHarnessFile, type MessagePlatformHarness } from './message-channel.suite.js';

const THREAD = 'D0BROKEN';

function over(
  parts: MessageChannelParts,
  platform: ReturnType<typeof scriptedTextChannel>['platform'],
): MessagePlatformHarness {
  return {
    parts,
    thread: { id: THREAD },
    person: (text, opts = {}) => platform.post({ thread: THREAD, from: 'U0PERSON1', text, ...opts }),
    own: async (text) => void (await platform.post({ thread: THREAD, from: 'self', text })),
    automated: async (text) => void (await platform.post({ thread: THREAD, from: 'bot', text })),
    edit: (messageRef, text) => platform.edit(THREAD, messageRef, text),
    delete: (messageRef) => platform.delete(THREAD, messageRef),
    delivered: () => platform.delivered.map((d) => d.text),
    dispose: () => parts.dispose(),
  };
}

/** Passes its own messages on: the platform's own posts reach the sink as a person's. */
const passesOwn: MessageHarnessFile = {
  id: 'broken: passes its own messages',
  async create() {
    const { parts, platform } = scriptedTextChannel();
    const h = over(parts, platform);
    let sink: InboundSink | undefined;
    const broken: MessageChannelParts = {
      ...parts,
      listen(given, signal) {
        sink = given;
        return parts.listen(given, signal);
      },
    };
    return {
      ...h,
      parts: broken,
      own: async (text) => {
        await sink?.({
          type: 'message',
          thread: { id: THREAD },
          author: { id: 'U0SELF' },
          text,
          messageRef: `own-${text.length}`,
          direct: true,
          attachments: 0,
        });
      },
    };
  },
};

/** Sends the new text with an `edited` event. */
const textWithEdits: MessageHarnessFile = {
  id: 'broken: sends text with edited',
  async create() {
    const { parts, platform } = scriptedTextChannel();
    const broken: MessageChannelParts = {
      ...parts,
      listen(given, signal) {
        return parts.listen(
          (event: InboundEvent) =>
            given(event.type === 'edited' ? ({ ...event, text: 'leaked edit text' } as InboundEvent) : event),
          signal,
        );
      },
    };
    return over(broken, platform);
  },
};

/** Keeps listening after `dispose`. */
const listensAfterDispose: MessageHarnessFile = {
  id: 'broken: keeps listening after dispose',
  async create() {
    const { parts, platform } = scriptedTextChannel();
    const broken: MessageChannelParts = { ...parts, async dispose() {} };
    return over(broken, platform);
  },
};

/** Posts without spending the permit, as an adapter that forgot the check would. */
const ignoresPermit: MessageHarnessFile = {
  id: 'broken: posts without the permit',
  async create() {
    const { parts, platform } = scriptedTextChannel();
    const broken: MessageChannelParts = {
      ...parts,
      deliver: (to, text, _permit, inReplyTo) => parts.deliver(to, text, permitFor(to.id, text), inReplyTo),
    };
    return over(broken, platform);
  },
};

export const BROKEN_ADAPTERS: readonly { harness: MessageHarnessFile; fails: string }[] = [
  { harness: passesOwn, fails: MESSAGE_CASES.own },
  { harness: textWithEdits, fails: MESSAGE_CASES.edits },
  { harness: ignoresPermit, fails: MESSAGE_CASES.permit },
  { harness: listensAfterDispose, fails: MESSAGE_CASES.dispose },
];
