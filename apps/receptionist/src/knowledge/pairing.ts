// Linking a chat account to a phone by a code proved on both (channels plan 4.4). A person writes
// `link` on a text channel, gets six digits, calls from their phone and keys them; the link is made
// only once they also press 1 after the fixed question (channels/pairing-filter.ts). All of it is code outside
// the model: no model issues, sees or checks a code, and nothing anybody writes or says makes a link.
//
// - Off unless the operator turned `identity.self_pairing` on; then `link` and digits are ordinary.
// - Both sides are attested by their channel. A caller id or an account that is only claimed is refused.
// - A code is kept as a keyed hash, lives ten minutes and is used up the moment it is matched, so
//   hanging up at the question spends it. Asking again replaces the code before.
// - Guessing is bounded, in the receptionist's own file: codes asked for, wrong codes per phone and
//   wrong codes per receptionist, which pause all pairing.
// - Audit rows hold contact ids; the operator is told of every link and every `unlink`.
//
// It reads no settings itself (B5.27): whoever composes it says whether pairing is on.
import { createHmac, randomInt } from 'node:crypto';
import type { Clock } from '@cardea/conversation';
import type { Pairing, RedeemResult } from '../channels/pairing.js';
import { PAIRING_TEXT_LINES } from '../channels/text/lines.js';
import { CONTACT_LINK_ACTION, type ContactLinkAction, writeAudit } from '../log/audit.js';
import type { Store } from '../store/sqlite.js';
import { type ContactLink, linkContact, linkOf, resolveAcross, unlinkContact } from './contact-links.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const PAIRING_LIMITS = Object.freeze({
  codeMs: 10 * MINUTE_MS,
  /** Codes one text identity may ask for in a day. */
  codesPerDay: 10,
  /** Wrong codes one phone contact may key in a day. */
  wrongPerDay: 5,
  /** Wrong codes one receptionist takes in an hour; the last of them pauses pairing for an hour. */
  wrongPerHour: 20,
  pauseMs: HOUR_MS,
});

/** A receptionist's file, opened for one read or one transaction. */
export interface PairingStore {
  read<T>(fn: (db: Store) => Promise<T>): Promise<T>;
  change<T>(fn: (tx: Store, receptionistId: string) => Promise<T>): Promise<T>;
}

export interface PairingDeps {
  /** The receptionist, for the command a notice names. */
  slug: string;
  store: PairingStore;
  /** Whether `identity.self_pairing` is on as stored now. */
  enabled(): Promise<boolean>;
  salt(): Promise<string>;
  clock: Clock;
  /** Tells the operator, through the notice dispatcher. Fixed text with a contact id in it. */
  notify?(text: string): Promise<void>;
  /** Receives failures; never given a code or anything a party wrote. */
  warn?(error: unknown, message: string): void;
  /**
   * The links the other receptionists of the install hold for an id, when `callers.shared_memory` is
   * on (D58); none when it is off. Without it, only this receptionist's own links count.
   */
  linksElsewhere?(contactId: string): Promise<readonly (ContactLink | undefined)[]>;
  /** Test seam: the next code. */
  newCode?(): string;
}

const randomCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** Wrong codes are counted over an hour; the one that reaches the limit pauses pairing for the next. */
async function pausedAt(db: Store, now: number): Promise<boolean> {
  const { wrongPerHour, pauseMs } = PAIRING_LIMITS;
  const rows = await db.all<{ at: number }>('select at from pairing_attempts where at > ? order by at', [
    now - pauseMs - HOUR_MS,
  ]);
  return rows.some(({ at }, i) => {
    const first = rows[i - wrongPerHour + 1];
    return first !== undefined && at - first.at < HOUR_MS && now < at + pauseMs;
  });
}

const countOf = async (db: Store, from: string, params: unknown[]): Promise<number> =>
  Number((await db.get<{ n: number }>(`select count(*) as n from ${from}`, params))?.n ?? 0);

export function createPairing(deps: PairingDeps): Pairing {
  const { store, clock } = deps;
  const { codeMs, codesPerDay, wrongPerDay, wrongPerHour } = PAIRING_LIMITS;
  const warn = deps.warn ?? (() => {});
  const newCode = deps.newCode ?? randomCode;
  /** How to reach each person who was given a code. In memory: after a restart only the operator is told. */
  const waiting = new Map<string, (line: string) => Promise<void>>();

  const hashOf = async (code: string): Promise<string> =>
    createHmac('sha256', await deps.salt())
      .update(`pairing:${code}`, 'utf8')
      .digest('hex');

  const on = async (): Promise<boolean> => {
    try {
      return await deps.enabled();
    } catch (error) {
      warn(error, 'whether people may link their chat accounts could not be read; it stays off');
      return false;
    }
  };

  const audited = (
    tx: Store,
    receptionistId: string,
    action: ContactLinkAction,
    ids: { subjectId: string; contactId?: string },
  ): Promise<void> =>
    writeAudit(tx, {
      kind: CONTACT_LINK_ACTION,
      actor: 'system',
      receptionistId,
      at: new Date(clock.now()).toISOString(),
      action,
      ...ids,
    });

  const notify = async (text: string): Promise<void> => {
    await deps
      .notify?.(text)
      .catch((error: unknown) => warn(error, 'a notice about a linked chat account was not sent'));
  };

  /** Codes asked for in the last day, the spent and the expired ones included. */
  const recent = (now: number): number => now + codeMs - DAY_MS;

  return {
    async resolveContact(contactId) {
      try {
        const elsewhere = async () => (await deps.linksElsewhere?.(contactId)) ?? [];
        const found = await store.read((db) => resolveAcross(db, contactId, elsewhere));
        if (found.conflict) {
          warn(
            new Error(`${contactId} is linked to different contacts`),
            'receptionists of this install link one identity to different contacts; here it stays unlinked',
          );
        }
        return found.contactId;
      } catch (error) {
        // Nothing of the linked contact is shown: the session runs under its own id.
        warn(error, 'the contact links could not be read');
        return contactId;
      }
    },

    text: {
      async link({ aliasId, kind, attested }, tell) {
        if (!(await on())) return undefined;
        if (!attested) return PAIRING_TEXT_LINES.claimed;
        try {
          const codes = new Map<string, string>();
          // Hashed before the transaction: the salt is read through a handle of its own.
          for (let i = 0; i < 20; i++) {
            const code = newCode();
            codes.set(await hashOf(code), code);
          }
          const line = await store.change(async (tx, receptionistId) => {
            const now = clock.now();
            if ((await linkOf(tx, aliasId)) !== undefined) return PAIRING_TEXT_LINES.alreadyLinked;
            if (await pausedAt(tx, now)) return PAIRING_TEXT_LINES.paused;
            await tx.run('delete from pairing_codes where expires_at <= ?', [recent(now)]);
            const asked = await countOf(tx, 'pairing_codes where alias_contact_id = ?', [aliasId]);
            if (asked >= codesPerDay) return PAIRING_TEXT_LINES.tooMany;
            await tx.run('update pairing_codes set used_at = ? where alias_contact_id = ? and used_at is null', [
              now,
              aliasId,
            ]);
            for (const [hash, code] of codes) {
              const made = await tx.run(
                'insert into pairing_codes (code_hash, alias_contact_id, alias_kind, expires_at) values (?, ?, ?, ?) on conflict (code_hash) do nothing',
                [hash, aliasId, kind, now + codeMs],
              );
              if (made.changes === 0) continue;
              await audited(tx, receptionistId, 'code_issued', { subjectId: aliasId });
              return PAIRING_TEXT_LINES.code(code);
            }
            return PAIRING_TEXT_LINES.unavailable;
          });
          waiting.set(aliasId, tell);
          return line;
        } catch (error) {
          warn(error, 'a pairing code could not be made');
          return PAIRING_TEXT_LINES.unavailable;
        }
      },

      async unlink(aliasId) {
        try {
          const link = await store.change(async (tx, receptionistId) => {
            const held = await linkOf(tx, aliasId);
            if (held?.linkedBy !== 'pairing') return undefined;
            await unlinkContact(tx, aliasId);
            await audited(tx, receptionistId, 'unlinked', { subjectId: aliasId, contactId: held.contactId });
            return held;
          });
          if (link === undefined) return undefined;
          await notify(`A person undid the link of their chat account (${link.aliasKind}, ${aliasId}) to a phone.`);
          return PAIRING_TEXT_LINES.unlinked;
        } catch (error) {
          warn(error, 'a link could not be undone');
          return PAIRING_TEXT_LINES.unavailable;
        }
      },
    },

    phone: {
      async active() {
        if (!(await on())) return false;
        try {
          const since = recent(clock.now());
          return await store.read(async (db) => (await countOf(db, 'pairing_codes where expires_at > ?', [since])) > 0);
        } catch (error) {
          warn(error, 'the pairing codes could not be read');
          return false;
        }
      },

      async redeem(contactId, code) {
        const hash = await hashOf(code);
        return store.change<RedeemResult>(async (tx, receptionistId) => {
          const now = clock.now();
          // Refused before the code is looked at: a right code after too many wrong ones helps nobody.
          if (await pausedAt(tx, now)) return { ok: false, why: 'paused' };
          await tx.run('delete from pairing_attempts where at <= ?', [now - DAY_MS]);
          const wrong = await countOf(tx, 'pairing_attempts where contact_id = ?', [contactId]);
          if (wrong >= wrongPerDay) return { ok: false, why: 'too_many' };
          const row = await tx.get<{ alias_contact_id: string }>(
            'select alias_contact_id from pairing_codes where code_hash = ? and used_at is null and expires_at > ?',
            [hash, now],
          );
          if (row !== undefined) {
            await tx.run('update pairing_codes set used_at = ? where code_hash = ?', [now, hash]);
            return { ok: true, aliasId: row.alias_contact_id };
          }
          await tx.run('insert into pairing_attempts (contact_id, at) values (?, ?)', [contactId, now]);
          await audited(tx, receptionistId, 'code_refused', { subjectId: contactId });
          const hour = await countOf(tx, 'pairing_attempts where at > ?', [now - HOUR_MS]);
          if (hour >= wrongPerHour) await audited(tx, receptionistId, 'pairing_paused', { subjectId: contactId });
          return { ok: false, why: 'wrong' };
        });
      },

      async confirm(aliasId, contactId) {
        if (!(await on())) return false;
        const made = await store.change(async (tx, receptionistId) => {
          const at = new Date(clock.now()).toISOString();
          const code = await tx.get<{ alias_kind: string }>(
            'select alias_kind from pairing_codes where alias_contact_id = ? order by expires_at desc',
            [aliasId],
          );
          if (code === undefined) return undefined;
          const result = await linkContact(tx, {
            aliasId,
            contactId,
            aliasKind: code.alias_kind,
            linkedBy: 'pairing',
            at,
          });
          if (!result.ok || !result.created) return undefined;
          await audited(tx, receptionistId, 'linked', { subjectId: aliasId, contactId: result.link.contactId });
          return result.link;
        });
        if (made === undefined) return false;
        const tell = waiting.get(aliasId);
        waiting.delete(aliasId);
        await tell?.(PAIRING_TEXT_LINES.linked).catch((error: unknown) =>
          warn(error, 'a person could not be told that a phone was linked'),
        );
        await notify(
          `A chat account (${made.aliasKind}, ${aliasId}) was linked to a phone with a pairing code. To undo it: cardea contacts identities unlink ${deps.slug} ${aliasId}`,
        );
        return true;
      },
    },
  };
}
