// The store of "improve for others" (s23-setting-and-approval, docs/plan.md sections 4.1 to 4.3 of
// cardea-s23-improve-for-others), in instance.db (migrations 0027 and 0028): the install-wide setting, the shares a person
// reviews and the audit of every change. A share holds the exact bytes of its lesson file and their sha256; a person
// approves those bytes, and an approval applies only while the stored bytes still have the hash that was shown. The
// audit holds ids, kinds, hashes and surfaces only, never a lesson's text.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { migrate } from '../store/migrate.js';
import { openStore, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import type { LessonKind } from './lesson.js';

/** The tables of this store; the install's private index leaves them out (install-index.ts). */
export const SHARE_TABLES: readonly string[] = ['share_config', 'shares', 'share_audit'];

export const SHARE_STATES = ['waiting', 'approved', 'dropped'] as const;
export type ShareState = (typeof SHARE_STATES)[number];

export const SHARE_ACTIONS = [
  'on',
  'off',
  'prepared',
  'approved',
  'edited',
  'dropped',
  'exported',
  'repository',
] as const;
export type ShareAction = (typeof SHARE_ACTIONS)[number];

export interface Share {
  id: string;
  receptionist: string;
  state: ShareState;
  /** The exact bytes of the lesson file; null once dropped. */
  body: string | null;
  /** The sha256 of `body`, lowercase hex; null once dropped. */
  hash: string | null;
  kinds: LessonKind[];
  /** The versions or calls the lessons came from. */
  sources: string[];
  createdAt: number;
  decidedAt: number | null;
}

export interface ShareAuditRow {
  at: number;
  action: ShareAction;
  share_id: string | null;
  kinds: string | null;
  hash: string | null;
  via: string;
  approval_id: string | null;
}

/** The sha256 of the UTF-8 bytes of `body`, lowercase hex. */
export function shareHash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** Runs `fn` on instance.db, migrated. */
export async function withShareStore<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

interface ShareRow {
  id: string;
  receptionist: string;
  state: ShareState;
  body: string | null;
  hash: string | null;
  kinds: string;
  sources_json: string;
  created_at: number;
  decided_at: number | null;
}

const shareOf = (row: ShareRow): Share => ({
  id: row.id,
  receptionist: row.receptionist,
  state: row.state,
  body: row.body,
  hash: row.hash,
  kinds: row.kinds === '' ? [] : (row.kinds.split(',') as LessonKind[]),
  sources: JSON.parse(row.sources_json) as string[],
  createdAt: row.created_at,
  decidedAt: row.decided_at,
});

/** Whether the setting is on; off when it was never set. */
export async function readShareOn(store: Store): Promise<boolean> {
  const row = await store.get<{ improve_for_others: number }>(
    'select improve_for_others from share_config where id = 1',
  );
  return row?.improve_for_others === 1;
}

/** The public repository a link is made for, as owner/name; null when no person has set one (s23-export). */
export async function readShareRepository(store: Store): Promise<string | null> {
  const row = await store.get<{ repository: string | null }>('select repository from share_config where id = 1');
  return row?.repository ?? null;
}

/** Sets or clears the repository address. The audit row holds the surface only, never the address. */
export async function setShareRepository(
  store: Store,
  repository: string | null,
  by: { at: number; via: string; approvalId?: string },
): Promise<{ changed: boolean }> {
  return store.transaction(async (tx) => {
    const before = await readShareRepository(tx);
    await tx.run(
      `insert into share_config (id, improve_for_others, changed_at, repository) values (1, 0, ?, ?)
        on conflict (id) do update set repository = excluded.repository`,
      [by.at, repository],
    );
    if (before !== repository)
      await writeAudit(tx, {
        at: by.at,
        action: 'repository',
        via: by.via,
        ...(by.approvalId === undefined ? {} : { approval_id: by.approvalId }),
      });
    return { changed: before !== repository };
  });
}

export async function writeAudit(
  store: Store,
  row: Omit<ShareAuditRow, 'kinds' | 'share_id' | 'hash' | 'approval_id'> &
    Partial<Pick<ShareAuditRow, 'share_id' | 'hash' | 'approval_id'>> & { kinds?: readonly string[] },
): Promise<void> {
  await store.run(
    'insert into share_audit (at, action, share_id, kinds, hash, via, approval_id) values (?, ?, ?, ?, ?, ?, ?)',
    [
      row.at,
      row.action,
      row.share_id ?? null,
      row.kinds === undefined ? null : row.kinds.join(','),
      row.hash ?? null,
      row.via,
      row.approval_id ?? null,
    ],
  );
}

/**
 * Sets the setting. Switching off deletes every share not approved, so nothing waits to be shared; an approved
 * share stays with its hash. Returns whether it changed and how many shares were deleted.
 */
export async function setShareOn(
  store: Store,
  on: boolean,
  by: { at: number; via: string; approvalId?: string },
): Promise<{ changed: boolean; deleted: number }> {
  return store.transaction(async (tx) => {
    const before = await readShareOn(tx);
    await tx.run(
      `insert into share_config (id, improve_for_others, changed_at, approval_id) values (1, ?, ?, ?)
        on conflict (id) do update set improve_for_others = excluded.improve_for_others,
          changed_at = excluded.changed_at, approval_id = excluded.approval_id`,
      [on ? 1 : 0, by.at, by.approvalId ?? null],
    );
    // A dropped share keeps only its candidates, so they stay out of the next prepare.
    const deleted = on ? 0 : (await tx.run("delete from shares where state = 'waiting'")).changes;
    if (before !== on)
      await writeAudit(tx, {
        at: by.at,
        action: on ? 'on' : 'off',
        via: by.via,
        ...(by.approvalId === undefined ? {} : { approval_id: by.approvalId }),
      });
    return { changed: before !== on, deleted };
  });
}

export async function listShares(store: Store): Promise<Share[]> {
  const rows = await store.all<ShareRow>('select * from shares order by created_at, id');
  return rows.map(shareOf);
}

export async function readShare(store: Store, id: string): Promise<Share | undefined> {
  const row = await store.get<ShareRow>('select * from shares where id = ?', [id]);
  return row === undefined ? undefined : shareOf(row);
}

/** Every version or call already in a share, dropped ones included. */
export async function usedSources(store: Store): Promise<Set<string>> {
  const rows = await store.all<{ sources_json: string }>('select sources_json from shares');
  return new Set(rows.flatMap((row) => JSON.parse(row.sources_json) as string[]));
}

/** Stores a waiting share and audits it. */
export async function addShare(
  store: Store,
  share: { id: string; receptionist: string; body: string; kinds: readonly LessonKind[]; sources: readonly string[] },
  by: { at: number; via: string },
): Promise<string> {
  const hash = shareHash(share.body);
  await store.transaction(async (tx) => {
    await tx.run(
      `insert into shares (id, receptionist, state, body, hash, kinds, sources_json, created_at)
        values (?, ?, 'waiting', ?, ?, ?, ?, ?)`,
      [share.id, share.receptionist, share.body, hash, share.kinds.join(','), JSON.stringify(share.sources), by.at],
    );
    await writeAudit(tx, {
      at: by.at,
      action: 'prepared',
      share_id: share.id,
      kinds: share.kinds,
      hash,
      via: by.via,
    });
  });
  return hash;
}

/** Approves a waiting share whose bytes still have `hash`; false when they do not or it is not waiting. */
export async function approveShare(
  store: Store,
  id: string,
  hash: string,
  by: { at: number; via: string; approvalId?: string },
): Promise<boolean> {
  return store.transaction(async (tx) => {
    const { changes } = await tx.run(
      "update shares set state = 'approved', decided_at = ? where id = ? and state = 'waiting' and hash = ?",
      [by.at, id, hash],
    );
    if (changes === 0) return false;
    const share = await readShare(tx, id);
    await writeAudit(tx, {
      at: by.at,
      action: 'approved',
      share_id: id,
      kinds: share?.kinds ?? [],
      hash,
      via: by.via,
      ...(by.approvalId === undefined ? {} : { approval_id: by.approvalId }),
    });
    return true;
  });
}

/** Stores new bytes for a share that is not dropped; it waits again for its own approval. Returns the new hash. */
export async function replaceShare(
  store: Store,
  id: string,
  body: string,
  kinds: readonly LessonKind[],
  by: { at: number; via: string },
): Promise<string> {
  const hash = shareHash(body);
  await store.transaction(async (tx) => {
    await tx.run(
      "update shares set body = ?, hash = ?, kinds = ?, state = 'waiting', decided_at = null where id = ? and state <> 'dropped'",
      [body, hash, kinds.join(','), id],
    );
    await writeAudit(tx, { at: by.at, action: 'edited', share_id: id, kinds, hash, via: by.via });
  });
  return hash;
}

/** Deletes a share's file; the row keeps only the candidates it came from. */
export async function dropShare(store: Store, id: string, by: { at: number; via: string }): Promise<void> {
  await store.transaction(async (tx) => {
    const share = await readShare(tx, id);
    await tx.run(
      "update shares set state = 'dropped', body = null, hash = null, decided_at = ? where id = ? and state <> 'dropped'",
      [by.at, id],
    );
    await writeAudit(tx, { at: by.at, action: 'dropped', share_id: id, kinds: share?.kinds ?? [], via: by.via });
  });
}

export async function readShareAudit(store: Store): Promise<ShareAuditRow[]> {
  return store.all<ShareAuditRow>(
    'select at, action, share_id, kinds, hash, via, approval_id from share_audit order by id',
  );
}
