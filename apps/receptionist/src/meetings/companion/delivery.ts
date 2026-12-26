// Where a private note of the internal assistant goes (s18-private-notes): the live view always, the verified
// Slack direct message when there is one, and nowhere else.
//
// - One Slack message per note, to the verified DM only, and only while Slack still says it is a direct message
//   with that one user. `meetings.companion.private_note` says what it holds: the note (`full_note`, the
//   default) or "New note" with a link to the live view (`link_only`).
// - Slack failing, or no verified DM, leaves the note in the live view, marked not delivered or waiting. It is
//   never sent to another channel instead.
// - A push to the operator's devices says "new note" only: its body is the kind and the meeting id (s12-push).
// - Failures are logged by reason, never with the note.
import type { SecretBackend } from '@cardea/conversation';
import type { SlackTransport } from '../../adapters/channel/chat-sdk/types.js';
import type { ConversationEventBus } from '../../events/bus.js';
import type { CompanionDeliveryReason, CompanionDeliveryState } from '../../events/types.js';
import type { COMPANION_PRIVATE_NOTE } from '../../settings/schema.js';
import type { KeptNote } from './notice.js';
import { verifiedNoteDm } from './slack-destination.js';

export type PrivateNoteMode = (typeof COMPANION_PRIVATE_NOTE)[number];

/** The longest note text a Slack message carries; a longer one is cut. */
export const NOTE_MESSAGE_MAX = 1_500;

export interface NoteDeliveryDeps {
  readonly bus: Pick<ConversationEventBus, 'publishCompanion'>;
  readonly secrets: SecretBackend;
  /** The Slack Web API for this receptionist's Slack connection, or undefined when it has none. */
  slack(slug: string): Promise<SlackTransport | undefined>;
  /** The operator UI's link to a meeting's live view; undefined without an address. */
  link?(slug: string, meetingId: string): string | undefined;
  /** A push of kind `companion` whose body is the meeting id only. */
  push?(slug: string, meetingId: string): Promise<void>;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface NoteDelivery {
  /** Delivers one kept note and says where it went on the operator's stream. */
  deliver(slug: string, meetingId: string, note: KeptNote, mode: PrivateNoteMode): Promise<CompanionDeliveryState>;
  /**
   * One short message to the verified DM and nowhere else: a fixed confirmation of a reply, or a room line waiting
   * for the operator's yes (s18-speak-up). False when there is no verified DM or Slack failed; never sent elsewhere.
   */
  tell(slug: string, text: string): Promise<boolean>;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

/** The note as plain text for Slack: no control characters, one line per line, capped. */
function plainNote(text: string): string {
  const clean = text.replace(UNSAFE, ' ').trim();
  return clean.length > NOTE_MESSAGE_MAX ? `${clean.slice(0, NOTE_MESSAGE_MAX - 1)}…` : clean;
}

/** The Slack message for a note under `mode`. */
export function noteMessage(slug: string, note: KeptNote, mode: PrivateNoteMode, link: string | undefined): string {
  const where = link === undefined ? 'Open the live view to read it.' : `Read it in the live view: ${link}`;
  if (mode === 'link_only') return `New note from ${slug}'s internal assistant. ${where}`;
  return `Note from ${slug}'s internal assistant (${note.kind}):\n${plainNote(note.text)}`;
}

type Posted = 'delivered' | 'no_destination' | 'no_slack' | 'not_dm' | 'slack_failed';

export function createNoteDelivery(deps: NoteDeliveryDeps): NoteDelivery {
  /** Posts `text` to the verified DM while Slack still says it is a direct message with that one user. */
  const post = async (slug: string, text: () => string): Promise<Posted> => {
    const dm = await verifiedNoteDm(deps.secrets, slug).catch(() => undefined);
    if (dm === undefined) return 'no_destination';
    const slack = await deps.slack(slug).catch(() => undefined);
    if (slack === undefined) return 'no_slack';
    try {
      if (slack.conversationInfo !== undefined) {
        const info = await slack.conversationInfo(dm.channel);
        if (!info.isIm || info.isMpim || info.isChannel || info.user !== dm.user) return 'not_dm';
      }
      await slack.postMessage(dm.channel, text());
    } catch {
      return 'slack_failed';
    }
    return 'delivered';
  };

  return {
    async tell(slug, text) {
      const posted = await post(slug, () => plainNote(text));
      if (posted !== 'delivered' && posted !== 'no_destination') {
        deps.warn({ slug, reason: posted }, 'a message to the verified DM was not sent');
      }
      return posted === 'delivered';
    },
    async deliver(slug, meetingId, note, mode) {
      const said = (state: CompanionDeliveryState, reason?: CompanionDeliveryReason) => {
        try {
          deps.bus.publishCompanion({
            scopeId: slug,
            meetingId,
            type: 'companion.state',
            audience: 'operator_only',
            data: { step: 'delivery', noteId: note.id, state, ...(reason === undefined ? {} : { reason }) },
          });
        } catch {
          // An invalid event is counted by the bus; the note stays in the live view all the same.
        }
        return state;
      };

      // The push holds no note: the kind and the meeting id, and the live view reads the rest.
      void deps.push?.(slug, meetingId).catch(() => {});

      const posted = await post(slug, () => noteMessage(slug, note, mode, deps.link?.(slug, meetingId)));
      const fields = { slug, meetingId, noteId: note.id };
      switch (posted) {
        case 'no_destination':
          return said('waiting', 'no_destination');
        case 'no_slack':
          deps.warn(fields, 'private note not delivered: no Slack connection');
          return said('not_delivered', 'slack_failed');
        case 'not_dm':
          deps.warn(fields, 'private note not delivered: destination is no longer the DM');
          return said('not_delivered', 'not_dm');
        case 'slack_failed':
          deps.warn(fields, 'private note not delivered: Slack failed');
          return said('not_delivered', 'slack_failed');
      }
      return said('delivered');
    },
  };
}
