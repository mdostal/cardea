// The operator's private replies in Slack (s18-operator-replies): the verified user in the verified DM, and nobody
// else, nowhere else.
//
// - A message from the user who typed the code back, in the DM the code went to, is read by the internal assistant
//   before the Slack conversation, and the conversation never answers it as a guest.
// - A message that reads as a reply from anybody else, or in a channel, changes nothing; the attempt is recorded and
//   the message goes on to the conversation like any other.
// - Each reply from the verified DM is answered there with a short fixed confirmation of what it did, or why it
//   changed nothing (s18-speak-up); never with the reply's own words.
import type { SecretBackend } from '@cardea/conversation';
import type { SlackOperatorMessage } from '../../adapters/channel/chat-sdk/types.js';
import { looksLikeReply } from './replies.js';
import { verifiedNoteDm } from './slack-destination.js';

export interface SlackRepliesDeps {
  secrets: SecretBackend;
  /** One reply from the verified DM, to the meeting the assistant sits in now; answers the fixed confirmation. */
  reply(slug: string, text: string): Promise<string>;
  /** The fixed confirmation, to the verified DM only. */
  confirm?(slug: string, text: string): Promise<unknown>;
  /** A reply-like message from anywhere else, recorded and otherwise ignored. */
  ignored(slug: string, reason: 'other_user' | 'not_dm'): Promise<void>;
}

/** True when `message` was the verified operator's, so the Slack conversation must not answer it. */
export function slackOperatorReplies(deps: SlackRepliesDeps) {
  return async (slug: string, message: SlackOperatorMessage): Promise<boolean> => {
    const verified = await verifiedNoteDm(deps.secrets, slug);
    const operator =
      verified !== undefined &&
      message.direct &&
      message.user === verified.user &&
      message.channel === verified.channel;
    if (operator) {
      const confirmation = await deps.reply(slug, message.text);
      await deps.confirm?.(slug, confirmation);
      return true;
    }
    if (looksLikeReply(message.text)) await deps.ignored(slug, message.direct ? 'other_user' : 'not_dm');
    return false;
  };
}
