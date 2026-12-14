// `meetings.sync`: reads a receptionist's calendar now (j3-invite-auto-join, meetings plan 4.10). The
// running service reads it by itself every few minutes; this is for not waiting. The answer holds counts
// and no word of an invitation, so a client learns nothing that anyone outside has written.
import { z } from 'zod';
import { MEETING_STORE_STATES } from '../../meetings/store.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';

const syncInput = z.strictObject({ slug: slugField });

/** The answer of the operation; a command in another process reads the service's with it. */
export const SyncAnswerSchema = z.strictObject({
  receptionist: z.string(),
  read_at: z.string(),
  /** False when the calendar left something out; then nothing that is missing counts as cancelled. */
  complete: z.boolean(),
  /** New meetings, and those that are not as they were. */
  changed: z.number().int().min(0),
  /** The invitations of the next seven days by the state they are in now. */
  meetings: z.partialRecord(z.enum(MEETING_STORE_STATES), z.number().int().min(0)),
});

/** Reads the calendar now. */
export const meetingsSyncOperation: Operation<typeof syncInput, typeof SyncAnswerSchema> = {
  name: 'meetings.sync',
  description:
    "Read a receptionist's calendar now and decide about what is new, moved or cancelled. It needs the running service, which also does this by itself every few minutes. Returns counts only; a second call within seconds gets the same answer.",
  input: syncInput,
  output: SyncAnswerSchema,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug }) {
    const result = await meetingsOf(ctx).sync(ctx.home, slug);
    if (!result.ok) throw new RefusedOperationError(result.reason);
    const { readAt, complete, counts, changed } = result;
    return { receptionist: slug, read_at: readAt, complete, changed, meetings: counts };
  },
};
