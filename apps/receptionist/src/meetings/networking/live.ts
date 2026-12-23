// Networking mode in a running meeting (PANT-2766): feeds the intro drop (intro.ts) what the meeting
// says and types, follows the receptionist's breakout rooms, and posts through the way in's chat.
//
// - Captions always reach the drop. A chat line reaches it only with `meetings.networking.chat_invites`
//   on (off by default): chat is typed by anyone, so by default chat text never triggers a post.
// - What was heard is matched and dropped: never stored, logged or passed on (D42). Only the room and
//   what came of the intro are recorded.
// - The operator is asked with one fixed line naming the command that approves it; no guest text in it.
import type { MeetingRoomSignal, TextMeetingMedia } from '../../contracts/meeting.js';
import type { ConversationEventBus } from '../../events/bus.js';
import { createIntroDrop, type IntroConfig, type IntroDrop, type IntroOutcome } from './intro.js';

/** The networking settings an invitation is read with; read again on every invitation. */
export interface NetworkingConfig extends IntroConfig {
  chatInvites: boolean;
}

export interface AttachIntroDeps {
  meetingId: string;
  slug: string;
  media: TextMeetingMedia;
  bus: Pick<ConversationEventBus, 'subscribeChat'>;
  /** Whether this meeting is in networking mode now. */
  networking(): Promise<boolean>;
  config(): Promise<NetworkingConfig>;
  claim(room: number): Promise<boolean>;
  record(room: number, outcome: IntroOutcome): Promise<void>;
  /** Tells the operator on their own channels; one fixed line. */
  notify(slug: string, text: string): Promise<void>;
  /** Receives failures, never anything that was said. */
  warn(error: unknown, message: string): void;
  now(): number;
}

export interface AttachedIntro {
  drop: IntroDrop;
  close(): void;
}

/** The one line the operator is told when an intro waits for approval. */
export function introAskLine(slug: string, meetingId: string): string {
  return `${slug} was invited to post your intro in a meeting chat. To post it, run: cardea meetings intro approve ${slug} ${meetingId}`;
}

/** What the follow-up packet (PANT-2767) holds: people ranked and how many fit a segment. No word of them. */
export interface PacketCount {
  people: number;
  fits: number;
}

/**
 * The one push after a networking meeting: how many contact drafts are held, where to review them and,
 * when a follow-up packet was built, how many people it ranks. Counts and commands only, never a name,
 * a quote or a draft.
 */
export function harvestLine(
  slug: string,
  meetingId: string,
  added: number,
  incomplete: boolean,
  packet?: PacketCount,
): string {
  const drafts = added === 1 ? '1 new contact draft is' : `${added} new contact drafts are`;
  const partly = incomplete ? ' Some of the meeting could not be read.' : '';
  const ranked =
    packet === undefined || packet.people === 0
      ? ''
      : `. The follow-up packet ranks ${packet.people === 1 ? '1 person' : `${packet.people} people`}, ${packet.fits} fitting your segments. To read it, run: cardea meetings followup show ${slug} ${meetingId}`;
  return `${slug} left a networking meeting: ${drafts} held for you.${partly} To review them, run: cardea meetings contacts list ${slug} ${meetingId}${ranked}`;
}

export function attachIntroDrop(deps: AttachIntroDeps): AttachedIntro {
  let closed = false;
  const drop = createIntroDrop({
    networking: deps.networking,
    config: deps.config,
    claim: deps.claim,
    ...(deps.media.sendChat === undefined ? {} : { sendChat: deps.media.sendChat }),
    ask: (room) =>
      deps.notify(deps.slug, introAskLine(deps.slug, deps.meetingId)).catch((error: unknown) => {
        deps.warn(error, `the operator could not be told of an intro waiting in room ${room}`);
      }),
    outcome: (room: number, outcome: IntroOutcome) => {
      deps.record(room, outcome).catch((error: unknown) => deps.warn(error, 'an intro outcome could not be stored'));
    },
    now: deps.now,
  });

  deps.media.onUtterance((line) => {
    if (!closed && line.kind !== 'chat') drop.heard(line.text);
  });
  deps.media.onRoom?.((signal: MeetingRoomSignal) => {
    if (!closed) drop.room(signal.kind === 'moved' ? signal.room : undefined);
  });
  const stop = deps.bus.subscribeChat({ scopeId: deps.slug }, (event) => {
    if (closed || event.meetingId !== deps.meetingId) return;
    // Read the setting first: a chat line is only heard when the operator let chat invite.
    void deps
      .config()
      .then((config) => {
        if (!closed && config.chatInvites) drop.heard(event.untrusted.text.text);
      })
      .catch((error: unknown) => deps.warn(error, 'the networking settings could not be read'));
  });

  return {
    drop,
    close() {
      if (closed) return;
      closed = true;
      stop();
      // An ask still waiting lapses with the meeting.
      drop.room(undefined);
    },
  };
}
