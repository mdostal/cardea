import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ApplyResult } from './engine.js';

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const record = z.object({
  latest: version.nullable(),
  last_result: z
    .object({
      at: z.string(),
      from: version,
      to: version,
      outcome: z.enum(['ok', 'rolled_back', 'failed']),
      how: z.enum(['auto', 'confirmed']),
    })
    .nullable(),
  notice: z.object({ version, summary: z.string(), shown: z.boolean() }).nullable(),
});

function history(home: string) {
  try {
    return record.parse(JSON.parse(readFileSync(join(home, 'update-status.json'), 'utf8')));
  } catch {
    return { latest: null, last_result: null, notice: null };
  }
}

// Also applies to local mirrors and installs built without the shared release bundle.
export function updatesAllowed(home: string) {
  try {
    const config = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
    return (
      !!config &&
      typeof config === 'object' &&
      !Array.isArray(config) &&
      (config.updates === undefined || config.updates === true || config.updates === 'on')
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

export function updateStatus(home: string, installed: string, active: boolean, available?: string) {
  const previous = history(home);
  return {
    schema: 'pantheon.update-status/v1',
    updates: active && updatesAllowed(home) ? 'on' : 'off',
    installed,
    ...previous,
    latest: available ?? previous.latest,
    restore_point: null,
  };
}

// The journal owns recovery. A status write failure must never roll back a healthy service.
export function recordUpdate(home: string, result: ApplyResult, automatic: boolean, active: boolean) {
  if (!result.to || !['updated', 'rolled_back', 'rollback_failed', 'build_failed'].includes(result.outcome)) return;
  const ok = result.outcome === 'updated';
  const status = updateStatus(home, ok ? result.to : result.from, active, result.to);
  const line = result.lines.find((l) => l.startsWith('Updated to '));
  status.last_result = {
    at: new Date().toISOString(),
    from: result.from,
    to: result.to,
    outcome: ok ? 'ok' : result.outcome === 'rolled_back' ? 'rolled_back' : 'failed',
    how: automatic ? 'auto' : 'confirmed',
  };
  status.notice = ok && line ? { version: result.to, summary: line.slice(line.indexOf(': ') + 2), shown: true } : null;
  const path = join(home, 'update-status.json');
  const tmp = `${path}.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(status), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    result.lines.push('Could not save update status.');
  }
}
