// The functions behind `meetings.chat.import` and `meetings.chat.list` (PANT-2758). An import reads a
// saved chat, places its times on the meeting's day, and stores each message once against a meeting the
// receptionist knows, or against a new one made for it. It runs on the receptionist's own file, in
// whatever process asked: nothing is joined, sent or answered.
//
// Every message is outside text (D42): it is stored, counted and shown, never followed. No author, no
// message and no title is in a refusal, an audit row or a log line.
import type { ConversationEventBus } from '../events/bus.js';
import { untrustedText } from '../events/types.js';
import type { HomePath } from '../home/resolve.js';
import { type ChatFormat, type ChatLayout, type ParsedChat, parseChat } from '../meetings/chat/parse.js';
import { createMeetingChatStore } from '../meetings/chat/store.js';
import {
  isTimeZone,
  type LocalDate,
  localDate,
  machineTimeZone,
  nextDay,
  readLocalStart,
  wallClock,
} from '../meetings/chat/time.js';
import {
  CHAT_AUTHOR_MAX,
  CHAT_IMPORT_MAX_MESSAGES,
  CHAT_TEXT_MAX,
  chatDedupeKey,
  cut,
  type LiveChatLine,
  type MeetingChatMessage,
  type StoredChatMessage,
} from '../meetings/chat/types.js';
import { createMeetingStore, type StoredMeeting } from '../meetings/store.js';
import type { ChangeBy } from '../operations/types.js';
import { meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';

const DAY_MS = 86_400_000;
/** A clock time this much earlier than the one before it is on the next day. */
const ROLLOVER_SECONDS = 6 * 3600;
/** How many messages an import shows back, so that the operator can see it was read right. */
export const CHAT_PREVIEW = 5;

export interface ChatImportRequest {
  chat: { name: string; text: string };
  format: ChatFormat;
  /** A meeting the receptionist knows; or else `title` and `date` make a new one. */
  meetingId?: string;
  title?: string;
  /** `2026-12-16`, or with the start `2026-12-16T18:30`, on the clock of `timeZone`. */
  date?: string;
  /** The zone the chat's clock times are in; `booking.time_zone`, or the machine's, when absent. */
  timeZone?: string;
  dryRun: boolean;
}

export interface ChatImportReport {
  meetingId: string | null;
  created: boolean;
  dryRun: boolean;
  layout: ChatLayout;
  platform: StoredMeeting['platform'];
  timeZone: string;
  found: number;
  added: number;
  duplicates: number;
  systemLines: number;
  unreadLines: number;
  shortened: number;
  authors: number;
  firstAt: string;
  lastAt: string;
  /** When the meeting, and its chat with it, is deleted: its end plus `meetings.keep_days`; null while no period is set. */
  keptUntil: string | null;
  preview: { author: string; at: string; text: string }[];
}

export type ChatImportResult = ({ ok: true } & ChatImportReport) | { ok: false; reason: string };

export interface ChatPage {
  meeting: StoredMeeting;
  messages: StoredChatMessage[];
  total: number;
}

export interface MeetingChatServices {
  live(
    home: HomePath,
    slug: Slug,
    meetingId: string,
    lines: LiveChatLine[],
    by?: ChangeBy,
    room?: string,
  ): Promise<number | undefined>;
  importChat(home: HomePath, slug: Slug, request: ChatImportRequest, by: ChangeBy): Promise<ChatImportResult>;
  /** One meeting's chat; undefined when the receptionist has no such meeting. */
  list(
    home: HomePath,
    slug: Slug,
    meetingId: string,
    page: { limit: number; after?: number },
  ): Promise<ChatPage | undefined>;
}

/** The instants of every message: clock times on the meeting's day, offsets from its start. */
export function placeTimes(chat: ParsedChat, base: { date: LocalDate; startMs: number }, zone: string): number[] {
  let day = base.date;
  let previous: number | undefined;
  return chat.messages.map(({ time }) => {
    if (time.kind === 'offset') return base.startMs + time.seconds * 1000;
    if (previous !== undefined && time.seconds < previous - ROLLOVER_SECONDS) day = nextDay(day);
    previous = time.seconds;
    return wallClock(day, time.seconds, zone);
  });
}

const noSuchMeeting = (slug: Slug) =>
  new MeetingRefusal(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);

export function createMeetingChatServices(
  deps: { now?: () => number; bus?: Pick<ConversationEventBus, 'publishChat'> } = {},
): MeetingChatServices {
  const now = deps.now ?? Date.now;

  return {
    async live(home, slug, meetingId, lines, by, room) {
      const inserted = await withReceptionistFile(home, slug, async (store) => {
        return store.transaction(async (tx) => {
          const meetings = createMeetingStore(tx, now);
          const meeting = await meetings.get(meetingId);
          if (meeting?.platform !== 'google_meet') return undefined;
          if (room !== undefined) {
            const link = (await meetings.target(meetingId))?.link;
            // The scheduler deletes the target at the start of an unapproved invitation.
            // For a missed, skipped or failed join the operator selects the record by id alone.
            if (!link) {
              if (!['missed', 'skipped', 'failed'].includes(meeting.state)) return undefined;
            } else {
              if (!URL.canParse(link)) return undefined;
              const url = new URL(link);
              if (url.origin !== 'https://meet.google.com' || url.pathname.replace(/\/$/, '') !== `/${room}`)
                return undefined;
            }
          }
          const chats = createMeetingChatStore(tx, now);
          const fresh: LiveChatLine[] = [];
          for (const line of lines) {
            const message = {
              author: cut(line.author.trim(), CHAT_AUTHOR_MAX).text,
              at: line.at,
              text: cut(line.text.trim(), CHAT_TEXT_MAX).text,
            };
            const result = await chats.add(meetingId, [
              { ...message, meetingId, source: 'live', dedupeKey: chatDedupeKey(message) },
            ]);
            if (result.added) fresh.push(message);
          }
          if (by && fresh.length) await auditMeeting(tx, store.receptionistId, 'chat_live', meetingId, by);
          return fresh;
        });
      });
      if (!inserted) return undefined;
      for (const { author, at, text } of inserted) {
        deps.bus?.publishChat({
          type: 'meeting.chat',
          scopeId: slug,
          meetingId,
          data: { sentAtMs: Date.parse(at) },
          untrusted: { author: untrustedText(author, 'party'), text: untrustedText(text, 'party') },
        });
      }
      return inserted.length;
    },
    async importChat(home, slug, request, by) {
      const parsed = parseChat(request.chat.text, request.format);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      const { chat } = parsed;
      if (chat.messages.length > CHAT_IMPORT_MAX_MESSAGES) {
        return {
          ok: false,
          reason: `The chat has ${chat.messages.length} messages; one import takes at most ${CHAT_IMPORT_MAX_MESSAGES}. Split it in parts.`,
        };
      }
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const { document } = await readSettings(store);
          const zone = request.timeZone ?? document.booking?.time_zone ?? machineTimeZone();
          if (!isTimeZone(zone)) {
            throw new MeetingRefusal(
              'That time zone is not known; give one such as Europe/Berlin or America/New_York.',
            );
          }
          const meetings = createMeetingStore(store, now);
          const chats = createMeetingChatStore(store, now);

          let existing: StoredMeeting | undefined;
          let base: { date: LocalDate; startMs: number };
          let givenStart = false;
          if (request.meetingId !== undefined) {
            existing = await meetings.get(request.meetingId);
            if (existing === undefined) throw noSuchMeeting(slug);
            const startMs = Date.parse(existing.startsAt);
            base = { date: localDate(startMs, zone), startMs };
          } else {
            const start = readLocalStart(request.date ?? '');
            if (request.title === undefined || start === undefined) {
              throw new MeetingRefusal(
                'Name a meeting with its id, or give the new one a title and a date such as 2026-12-16 or 2026-12-16T18:30.',
              );
            }
            givenStart = start.seconds !== undefined;
            base = { date: start.date, startMs: wallClock(start.date, start.seconds ?? 0, zone) };
          }

          const times = placeTimes(chat, base, zone);
          let shortened = 0;
          const seen = new Set<string>();
          const messages: MeetingChatMessage[] = [];
          let inFile = 0;
          chat.messages.forEach((parsedMessage, index) => {
            const author = cut(parsedMessage.author, CHAT_AUTHOR_MAX);
            const text = cut(parsedMessage.text, CHAT_TEXT_MAX);
            if (author.cut || text.cut) shortened++;
            const at = new Date(times[index] ?? base.startMs).toISOString();
            const draft = { author: author.text, at, text: text.text };
            const dedupeKey = chatDedupeKey(draft);
            if (seen.has(dedupeKey)) {
              inFile++;
              return;
            }
            seen.add(dedupeKey);
            messages.push({ meetingId: existing?.id ?? '', ...draft, source: 'import', dedupeKey });
          });

          const sorted = [...times].sort((a, b) => a - b);
          const firstMs = sorted[0] ?? base.startMs;
          const lastMs = sorted.at(-1) ?? base.startMs;
          const startsAt = new Date(givenStart || existing !== undefined ? base.startMs : firstMs).toISOString();
          const endsMs = existing === undefined ? Math.max(lastMs, Date.parse(startsAt)) : Date.parse(existing.endsAt);
          const { keep_days } = meetingsOf(document);
          const keptUntil = keep_days === null ? null : new Date(endsMs + keep_days * DAY_MS).toISOString();
          const report = {
            dryRun: request.dryRun,
            layout: chat.layout,
            platform: existing?.platform ?? chat.platform,
            timeZone: zone,
            found: chat.messages.length,
            systemLines: chat.systemLines,
            unreadLines: chat.unreadLines,
            shortened,
            authors: new Set(messages.map(({ author }) => author.trim().toLowerCase())).size,
            firstAt: new Date(firstMs).toISOString(),
            lastAt: new Date(lastMs).toISOString(),
            keptUntil,
            preview: messages.slice(0, CHAT_PREVIEW).map(({ author, at, text }) => ({ author, at, text })),
          };

          if (request.dryRun) {
            const known = existing === undefined ? 0 : await chats.known(existing.id, [...seen]);
            return {
              ok: true as const,
              ...report,
              meetingId: existing?.id ?? null,
              created: false,
              added: messages.length - known,
              duplicates: inFile + known,
            };
          }

          const forMeeting = (meetingId: string) => messages.map((message) => ({ ...message, meetingId }));
          if (existing !== undefined) {
            const { id } = existing;
            const added = await store.transaction(async (tx) => {
              const result = await createMeetingChatStore(tx, now).add(id, forMeeting(id));
              await auditMeeting(tx, store.receptionistId, 'chat_import', id, by);
              return result;
            });
            return {
              ok: true as const,
              ...report,
              meetingId: id,
              created: false,
              added: added.added,
              duplicates: inFile + added.duplicates,
            };
          }
          let added = { added: 0, duplicates: 0 };
          const made = await meetings.putImported(
            { title: request.title ?? '', startsAt, endsAt: new Date(endsMs).toISOString(), platform: chat.platform },
            async (tx, id) => {
              added = await createMeetingChatStore(tx, now).add(id, forMeeting(id));
              await auditMeeting(tx, store.receptionistId, 'chat_import', id, by);
            },
          );
          return {
            ok: true as const,
            ...report,
            meetingId: made.id,
            created: true,
            added: added.added,
            duplicates: inFile + added.duplicates,
          };
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    list: (home, slug, meetingId, page) =>
      withReceptionistFile(home, slug, async (store) => {
        const meeting = await createMeetingStore(store, now).get(meetingId);
        if (meeting === undefined) return undefined;
        const chats = createMeetingChatStore(store, now);
        return { meeting, messages: await chats.list(meetingId, page), total: await chats.count(meetingId) };
      }),
  };
}
