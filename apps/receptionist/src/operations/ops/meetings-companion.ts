// The internal assistant sitting in (s18-sit-in): switch it on or off for one meeting the operator
// attends, or by a rule for every meeting of its series, and read where a meeting's switch comes from.
//
// - `meetings.companion` sets the switch (off unless set; `meetings.companion.sit_in` may make every
//   attended meeting on). With it on, the seat stays when the operator joins or says they are in it, as the
//   install's internal role, announced and listening only. Switching it on asks for a confirmation; a
//   script or an AI client confirms by calling it, like `meetings.mode`. Every change is audited. `private`,
//   `voice` and `chat` switch one meeting on and choose where a room line may go (s18-speak-up, proposed
//   D127): only ever narrower than the role's `meetings.companion.room_voice`, which stays protected.
// - `meetings.companion.status` reads one meeting's switch and where it comes from.
import { z } from 'zod';
import { COMPANION_CHOICE, COMPANION_ROOM, COMPANION_SWITCH } from '../../meetings/companion/store.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

const SOURCES = ['meeting', 'series', 'setting', 'default'] as const;

const companionInput = z.strictObject({
  slug: slugField,
  id: recordIdField,
  companion: z.enum(COMPANION_CHOICE),
  /** True sets the rule for every meeting of this meeting's series instead of this meeting alone. */
  series: z.boolean().optional(),
});
const view = {
  id: z.string(),
  companion: z.enum(COMPANION_SWITCH),
  source: z.enum(SOURCES),
  room: z.enum(COMPANION_ROOM),
};
const companionOutput = z.strictObject({ ...view, changed: z.boolean() });

/** Switches the internal assistant on or off for one meeting, or for its series. */
export const meetingsCompanionOperation: Operation<typeof companionInput, typeof companionOutput> = {
  name: 'meetings.companion',
  description:
    'Switch the internal assistant on or off for one coming or running meeting you attend; with series, for every meeting of its series. With it on, the meeting seat stays when you join or say you are in it, announces itself with the assistant name, listens and says nothing else. Anyone saying "stop recording" or "leave" stops it listening for the rest of the meeting. private, voice or chat switch one meeting on and choose where a room line may go: nowhere, aloud or the meeting chat, never more than the role\'s meetings.companion.room_voice allows.',
  input: companionInput,
  output: companionOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: ({ companion }) => companion !== 'off',
    describe: ({ slug, id, series, companion }) =>
      companion === 'voice' || companion === 'chat'
        ? `Have ${slug}'s internal assistant stay in meeting ${id} with you, and let a room line go ${companion === 'voice' ? 'aloud' : 'to the meeting chat'} as far as the role's room voice allows.`
        : `Have ${slug}'s internal assistant stay in ${series === true ? 'every meeting of the series of' : 'meeting'} ${id} with you: announced, listening, saying nothing else.`,
    scriptable: true,
  },
  async handler(ctx, { slug, id, companion, series }) {
    const result = await meetingsOf(ctx).companion(
      ctx.home,
      slug,
      { id, companion, ...(series === undefined ? {} : { series }) },
      changedBy(ctx),
    );
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return {
      id: result.id,
      companion: result.companion,
      source: result.source,
      room: result.room,
      changed: result.changed,
    };
  },
};

const statusInput = z.strictObject({ slug: slugField, id: recordIdField });
const statusOutput = z.strictObject(view);

/** Whether the internal assistant sits in on one meeting, and where that comes from. */
export const meetingsCompanionStatusOperation: Operation<typeof statusInput, typeof statusOutput> = {
  name: 'meetings.companion.status',
  description:
    "Whether the internal assistant stays in one meeting with you, and where that comes from: the meeting's own switch, its series, the setting, or the default (off).",
  input: statusInput,
  output: statusOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const result = await meetingsOf(ctx).companionStatus(ctx.home, slug, { id });
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { id: result.id, companion: result.companion, source: result.source, room: result.room };
  },
};

export const MEETINGS_COMPANION_OPERATIONS = [meetingsCompanionOperation, meetingsCompanionStatusOperation] as const;
