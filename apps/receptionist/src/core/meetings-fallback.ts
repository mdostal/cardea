// The functions behind `meetings.fallback.report`, `.dismiss` and `.status` (PANT-2763, D97): when the
// notetaker is out of a meeting, the operator is offered local capture of it, once.
//
// - A signal comes from Cardea's own joiner as its run ends (`observe`), from the notetaker adapter
//   where its provider says whether its bot is in (`notetaker`), or from the operator (`report`).
// - The first signal of a meeting writes its row and sends the offer: one fixed line on the operator's
//   own channels, naming the receptionist and the meeting id only. Later signals send nothing.
// - A signal never opens audio. The operator answers by starting a capture (meetings.capture.start, which
//   asks for the notice before any room audio) or by dismissing the offer.
// - A removal, or a refusal at the door, is an objection: room audio of the meeting is then refused by
//   meetings.capture.start for good. The operator's own voice notes and the chat stay open to them.
//
// What capture and chat keep is stored under the same meeting id, so the meeting stays one record.
import type { HomePath } from '../home/resolve.js';
import { createMeetingFallbackStore, type StoredFallback } from '../meetings/fallback/store.js';
import {
  type FallbackReport,
  type FallbackSignal,
  joinerSignal,
  type NotetakerPresence,
  offerLine,
  presenceSignal,
} from '../meetings/fallback/types.js';
import { orderFor } from '../meetings/joiners.js';
import { createMeetingStore, type StoredMeeting } from '../meetings/store.js';
import type { ChangeBy } from '../operations/types.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';

export interface FallbackOffer {
  id: string;
  fallback: StoredFallback | null;
  /** The line the operator was sent (or would be), while the offer stands. */
  offer: string | null;
  /** True when this call wrote the meeting's first signal, and so sent the offer. */
  offered: boolean;
}

type Result<T> = ({ ok: true } & T) | { ok: false; reason: string };

export interface MeetingFallbackServices {
  /** After a run of Cardea's own joiner ends: how it left may be a signal. */
  observe(home: HomePath, slug: Slug, id: string): Promise<FallbackOffer | undefined>;
  /** What the notetaker adapter says of its bot in one meeting. */
  notetaker(home: HomePath, slug: Slug, id: string, presence: NotetakerPresence): Promise<FallbackOffer | undefined>;
  /** The operator's one tap: the notetaker was removed, or never invited. */
  report(
    home: HomePath,
    slug: Slug,
    request: { id: string; what: FallbackReport },
    by: ChangeBy,
  ): Promise<Result<FallbackOffer>>;
  /** The operator does not want local capture of this meeting. */
  dismiss(home: HomePath, slug: Slug, request: { id: string }, by: ChangeBy): Promise<Result<FallbackOffer>>;
  status(home: HomePath, slug: Slug, request: { id: string }): Promise<Result<FallbackOffer>>;
}

export interface MeetingFallbackDeps {
  /** Sends one fixed line to the operator's own channels; only the running service has them. */
  notify?(slug: Slug, text: string): Promise<void>;
  now?: () => number;
}

const noSuchMeeting = (slug: Slug) =>
  new MeetingRefusal(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);

const refusal = (error: unknown): { ok: false; reason: string } => {
  if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
  throw error;
};

const REPORT_SIGNAL: Readonly<Record<FallbackReport, FallbackSignal>> = Object.freeze({
  removed: 'reported_removed',
  not_invited: 'reported_not_invited',
});

const offerOf = (slug: Slug, id: string, fallback: StoredFallback | null, offered: boolean): FallbackOffer => ({
  id,
  fallback,
  offer:
    fallback === null || fallback.answer !== null ? null : offerLine(slug, id, fallback.signal, fallback.objection),
  offered,
});

export function createMeetingFallbackServices(deps: MeetingFallbackDeps = {}): MeetingFallbackServices {
  const now = deps.now ?? Date.now;

  /** Records one signal; sends the offer when it was the meeting's first. Opens no audio. */
  const record = async (
    home: HomePath,
    slug: Slug,
    id: string,
    signalOf: (meeting: StoredMeeting, tx: Store) => FallbackSignal | undefined | Promise<FallbackSignal | undefined>,
    by?: ChangeBy,
  ): Promise<FallbackOffer | undefined> => {
    const written = await withReceptionistFile(home, slug, (store) =>
      store.transaction(async (tx) => {
        const meeting = await createMeetingStore(tx, now).get(id);
        if (meeting === undefined) throw noSuchMeeting(slug);
        const signal = await signalOf(meeting, tx);
        if (signal === undefined) return undefined;
        const { offer, fallback } = await createMeetingFallbackStore(tx, now).signal(meeting.id, signal);
        if (by !== undefined) await auditMeeting(tx, store.receptionistId, 'fallback_report', meeting.id, by);
        return offerOf(slug, meeting.id, fallback, offer);
      }),
    );
    // Told once: only the write of the first signal sends the line. A lost line is not retried.
    if (written?.offered === true && written.offer !== null) {
      await deps.notify?.(slug, written.offer).catch(() => undefined);
    }
    return written;
  };

  return {
    async observe(home, slug, id) {
      return record(home, slug, id, async (meeting, tx) => {
        const order = orderFor((await readSettings(tx)).document, meeting.platform);
        return joinerSignal(meeting, now(), order.includes('this_computer'));
      });
    },

    async notetaker(home, slug, id, presence) {
      const signal = presenceSignal(presence);
      if (signal === undefined) return undefined;
      return record(home, slug, id, () => signal);
    },

    async report(home, slug, { id, what }, by) {
      try {
        const written = await record(home, slug, id, () => REPORT_SIGNAL[what], by);
        if (written === undefined) throw noSuchMeeting(slug);
        return { ok: true, ...written };
      } catch (error) {
        return refusal(error);
      }
    },

    async dismiss(home, slug, { id }, by) {
      try {
        return await withReceptionistFile(home, slug, (store) =>
          store.transaction(async (tx) => {
            const meeting = await createMeetingStore(tx, now).get(id);
            if (meeting === undefined) throw noSuchMeeting(slug);
            const fallbacks = createMeetingFallbackStore(tx, now);
            if ((await fallbacks.get(id)) === undefined) {
              throw new MeetingRefusal('There is no offer of local capture for this meeting.');
            }
            await fallbacks.answer(id, 'dismissed');
            await auditMeeting(tx, store.receptionistId, 'fallback_dismiss', id, by);
            return { ok: true as const, ...offerOf(slug, id, (await fallbacks.get(id)) ?? null, false) };
          }),
        );
      } catch (error) {
        return refusal(error);
      }
    },

    async status(home, slug, { id }) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await createMeetingStore(store, now).get(id);
          if (meeting === undefined) throw noSuchMeeting(slug);
          const fallback = (await createMeetingFallbackStore(store, now).get(id)) ?? null;
          return { ok: true as const, ...offerOf(slug, id, fallback, false) };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
