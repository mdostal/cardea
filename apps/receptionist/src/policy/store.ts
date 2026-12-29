// Where a receptionist's calendar policy is kept (S13.5, PANT-2938, D10): one private file in the
// receptionist's own directory, `<home>/receptionists/<slug>/calendar-policy.json`, written whole
// through a temp file renamed over it. Nothing else of the install reads it, and no other
// receptionist's policy is ever loaded for a session.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, mkdirSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { syncToDisk } from '../home/durable.js';
import { openPrivate } from '../home/guards.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, parseSlug } from '../store/slug.js';
import { type CalendarPolicy, CalendarPolicySchema } from './schema.js';

export const POLICY_FILE = 'calendar-policy.json';

const StoredPolicySchema = z.strictObject({
  policy: CalendarPolicySchema,
  imported_at: z.iso.datetime(),
  /** The approval it was imported under, when it came over the API or MCP. */
  approval_id: z.string().max(128).optional(),
});
export type StoredPolicy = z.infer<typeof StoredPolicySchema>;

/** The receptionist's directory, after checking the slug stays inside the home. */
function receptionistDir(home: HomePath, slug: string): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  return dir.dir;
}

/** The stored policy of a receptionist, or undefined when none was imported. Throws on a damaged file. */
export function readCalendarPolicy(home: HomePath, slug: string): StoredPolicy | undefined {
  let text: string;
  try {
    text = readFileSync(join(receptionistDir(home, slug), POLICY_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const parsed = StoredPolicySchema.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(`the calendar policy of ${slug} is damaged; import it again with cardea policy import`);
  return parsed.data;
}

/** Replaces a receptionist's policy. */
export function writeCalendarPolicy(
  home: HomePath,
  slug: string,
  policy: CalendarPolicy,
  meta: { now: Date; approvalId?: string },
): StoredPolicy {
  const dir = receptionistDir(home, slug);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stored: StoredPolicy = {
    policy,
    imported_at: meta.now.toISOString(),
    ...(meta.approvalId === undefined ? {} : { approval_id: meta.approvalId }),
  };
  const target = join(dir, POLICY_FILE);
  const temp = join(dir, `.${POLICY_FILE}.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, `${JSON.stringify(stored, null, 2)}\n`);
      syncToDisk(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return stored;
}
