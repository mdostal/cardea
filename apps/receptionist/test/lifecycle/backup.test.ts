import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { instanceServices } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { backupReceptionist, MANIFEST_FILE } from '../../src/lifecycle/backup-restore.js';
import { operations } from '../../src/operations/index.js';
import {
  openReceptionistStore,
  RECEPTIONIST_APPLICATION_ID,
  RECEPTIONIST_DB,
} from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { makeScratchTracker, seedReceptionist, writeSecretsEnv } from './helpers.js';

const { scratch, cleanup } = makeScratchTracker();
afterEach(cleanup);

function allFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) out.push(...allFiles(p));
    else out.push(p);
  }
  return out;
}

describe('receptionist.backup (M5.78)', () => {
  it('consistent backup without secrets', async () => {
    const home = scratch('cardea-m578-home-') as HomePath;
    const dest = scratch('cardea-m578-dest-');
    const plantedSecret = 'super-secret-value-never-backup-999';
    writeSecretsEnv(home, [`CARDEA_ALPHA_LLM_API_KEY=${plantedSecret}`]);

    const { slug } = await seedReceptionist(home, 'alpha', {
      calls: 3,
      messages: 2,
      providerRecordingId: 'RE00000000000000000000000000000001',
      adapterFile: { dir: 'adapters/memory', name: 'note.txt', content: 'adapter data' },
    });

    const profile = join(home, 'receptionists', slug, 'adapters', 'channel.meet-browser', 'chrome');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'Cookies'), plantedSecret);

    // Simulate concurrent writes in progress while backup runs.
    const sys = await openSystemStore(home);
    const liveStore = await openReceptionistStore(home, slug, sys);
    const writePromise = (async () => {
      for (let i = 0; i < 5; i++) {
        await liveStore.run(
          `insert into messages (id, call_id, contact_id, caller_name, summary, summary_provenance, created_at)
           values (?, ?, ?, ?, ?, 'summary', ?)`,
          [`msg-live-${i}`, null, 'contact-live', 'Live Caller', `Live ${i}`, new Date().toISOString()],
        );
      }
    })();

    for (let n = 0; n < 60; n++)
      await liveStore.run(
        `insert into mail_seen values ('channel.gmail', ?, ?, 'm1', 't1', 'left', '2026-01-01T00:00:00.000Z', ?)`,
        [`contact-${n % 7}`, `r${n}`, `${'word '.repeat(30)}a preview of a private mail`],
      );
    const result = await backupReceptionist(home, { slug, to: dest, via: 'cli' });
    await writePromise;
    await liveStore.close();
    await sys.close();

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Mode 0700 on backup directory.
    expect(statSync(result.backupDir).mode & 0o777).toBe(0o700);

    // Copied DB passes SQLite integrity_check and row counts match manifest.
    const copiedDb = join(result.backupDir, RECEPTIONIST_DB);
    expect(existsSync(copiedDb)).toBe(true);
    const copy = await openStore(copiedDb, { applicationId: RECEPTIONIST_APPLICATION_ID });
    try {
      const integrity = await copy.get<{ integrity_check: string }>('pragma integrity_check');
      expect(integrity?.integrity_check).toBe('ok');
      const callsCount = await copy.get<{ n: number }>('select count(*) as n from calls');
      expect(callsCount?.n).toBe(result.manifest.rowCounts.calls);
      expect(callsCount?.n).toBe(3);
      const msgsCount = await copy.get<{ n: number }>('select count(*) as n from messages');
      expect(msgsCount?.n).toBe(result.manifest.rowCounts.messages);
    } finally {
      await copy.close();
    }

    // Adapter file was copied.
    expect(existsSync(join(result.backupDir, 'adapters/memory/note.txt'))).toBe(true);
    expect(existsSync(join(result.backupDir, MANIFEST_FILE))).toBe(true);

    // Nor what a search of the mailbox found.
    for (const file of allFiles(result.backupDir))
      expect(readFileSync(file).includes('a preview of a private mail')).toBe(false);

    // No file in the backup contains the planted secret value or secrets.env.
    for (const file of allFiles(result.backupDir)) {
      expect(file.endsWith(SECRETS_FILE)).toBe(false);
      const bytes = readFileSync(file);
      expect(bytes.includes(Buffer.from(plantedSecret))).toBe(false);
    }

    // Refused inside a git work tree.
    const fakeRepo = scratch('cardea-m578-git-');
    mkdirSync(join(fakeRepo, '.git'));
    const gitRefused = await backupReceptionist(home, { slug, to: fakeRepo, via: 'cli' });
    expect(gitRefused.ok).toBe(false);

    // Over API, target outside <home>/backups/ is refused.
    const apiRefused = await backupReceptionist(home, { slug, to: dest, via: 'api' });
    expect(apiRefused.ok).toBe(false);
  });

  it('an approved request keeps the limits of the surface that asked', async () => {
    const home = scratch('cardea-backup-approved-') as HomePath;
    await seedReceptionist(home, 'studio', { calls: 1 });
    const dest = scratch('cardea-backup-elsewhere-');
    const port = createTerminalApprovals({ home, ops: operations, services: instanceServices({}) });
    const ask = (to: string) =>
      port.request({
        operation: 'receptionist.backup',
        receptionistSlug: 'studio',
        input: { slug: 'studio', to },
        summary: 'Back up studio',
        surface: 'api',
      });
    const outside = await ask(dest);
    await expect(port.approve(outside.id, 'operator')).rejects.toThrow(/backups/);
    expect(readdirSync(dest)).toEqual([]);

    const inside = await ask(join(home, 'backups'));
    expect(await port.approve(inside.id, 'operator')).toMatchObject({ ok: true });
    expect(readdirSync(join(home, 'backups'))).toHaveLength(1);
  });
});
