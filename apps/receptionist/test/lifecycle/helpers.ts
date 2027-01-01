import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HomePath } from '../../src/home/resolve.js';
import { createReceptionistDatabase, RECEPTIONIST_DB } from '../../src/store/receptionist-store.js';
import {
  containedReceptionistDir,
  ensureReceptionistsRoot,
  makeReceptionistDirExclusive,
  parseSlug,
  type Slug,
} from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

export function makeScratchTracker(): { scratch: (prefix: string) => string; cleanup: () => void } {
  const dirs: string[] = [];
  return {
    scratch(prefix: string) {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    },
    cleanup() {
      while (dirs.length > 0) {
        const dir = dirs.pop();
        if (dir) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

export function mustSlug(raw: string): Slug {
  const parsed = parseSlug(raw);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

export async function seedReceptionist(
  home: HomePath,
  slugRaw: string,
  opts: {
    brand?: string;
    blurb?: string;
    calls?: number;
    messages?: number;
    providerRecordingId?: string;
    adapterFile?: { dir: string; name: string; content: string };
    routeId?: string;
  } = {},
): Promise<{ id: string; slug: Slug; dir: string }> {
  const slug = mustSlug(slugRaw);
  const root = ensureReceptionistsRoot(home);
  if (!root.ok) throw new Error(root.reason);

  const sys = await openSystemStore(home);
  try {
    const dirCheck = containedReceptionistDir(home, slug);
    if (!dirCheck.ok) throw new Error(dirCheck.reason);
    const made = makeReceptionistDirExclusive(dirCheck.dir);
    if (!made.ok) throw new Error(made.reason);

    const id = randomUUID();
    const store = await createReceptionistDatabase(dirCheck.dir, {
      receptionistId: id,
      instanceId: sys.instanceId,
      brand: opts.brand ?? `Brand ${slug}`,
      blurb: opts.blurb ?? `Blurb for ${slug}`,
    });
    try {
      const now = new Date().toISOString();
      const callCount = opts.calls ?? 1;
      for (let i = 0; i < callCount; i++) {
        const callId = `call-${slug}-${i}`;
        await store.run(
          `insert into calls (id, contact_id, started_at, ended_at, channel_id, runtime_id, model_id, rules_hash, outcome_kind, outcome_json, counters_json, recording_state, summary, audio_recording_id)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            callId,
            `contact-${i}`,
            now,
            now,
            'channel.console',
            'console',
            'llm.fake',
            '0'.repeat(64),
            'message_taken',
            '{}',
            '{}',
            'off',
            `Summary ${i}`,
            i === 0 ? (opts.providerRecordingId ?? null) : null,
          ],
        );
      }
      const msgCount = opts.messages ?? 1;
      for (let i = 0; i < msgCount; i++) {
        await store.run(
          `insert into messages (id, call_id, contact_id, caller_name, summary, summary_provenance, created_at)
           values (?, ?, ?, ?, ?, 'summary', ?)`,
          [
            `msg-${slug}-${i}`,
            callCount > 0 ? `call-${slug}-0` : null,
            `contact-${i}`,
            'Caller Example',
            `Hello ${i}`,
            now,
          ],
        );
      }

      await sys.registerReceptionist(store, {
        id,
        slug,
        brand: opts.brand ?? `Brand ${slug}`,
        blurb: opts.blurb ?? `Blurb for ${slug}`,
        actor: 'operator',
      });

      if (opts.routeId) {
        await sys.ensureRouteBinding({
          routeId: opts.routeId,
          receptionistId: id,
          adapterId: 'channel.phone-twilio',
        });
      }
    } finally {
      await store.close();
    }

    if (opts.adapterFile) {
      const sub = join(dirCheck.dir, opts.adapterFile.dir);
      mkdirSync(sub, { recursive: true, mode: 0o700 });
      writeFileSync(join(sub, opts.adapterFile.name), opts.adapterFile.content, { mode: 0o600 });
    }

    // Ensure cardea.db exists
    void RECEPTIONIST_DB;
    return { id, slug, dir: dirCheck.dir };
  } finally {
    await sys.close();
  }
}

export function writeSecretsEnv(home: HomePath, lines: string[]): string {
  const path = join(home, SECRETS_FILE);
  writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}
