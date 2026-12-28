// Networking mode (PANT-2766): attend one meeting as a networking event, and answer the intro the
// receptionist was invited to post there.
//
// - `meetings.mode` sets the mode of one coming or running meeting. In networking mode the receptionist
//   posts the operator's intro (`meetings.networking.*`, protected settings) once per room when the
//   room is invited to introduce itself, and harvests contacts after it.
// - `meetings.intro.approve` and `meetings.intro.decline` answer an intro waiting under
//   `meetings.networking.intro_post` = ask. They need the running service. Approving is
//   not an MCP tool (src/control/exclusions.ts): posting into a meeting is the operator's word, never an
//   AI client's. Declining is one (PANT-3396): it posts nothing.
import { z } from 'zod';
import { MEETING_MODES } from '../../meetings/networking/store.js';
import { RefusedOperationError } from '../registry.js';
import type { IntroAnswer, MeetingIntroResult, Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';
import { meetingsOf } from './meetings.js';
import { changedBy } from './meetings-chat.js';
import { recordIdField } from './records.js';

const modeInput = z.strictObject({ slug: slugField, id: recordIdField, mode: z.enum(MEETING_MODES) });
const modeOutput = z.strictObject({ id: z.string(), mode: z.enum(MEETING_MODES), changed: z.boolean() });

/** Attends one meeting in networking mode, or back in the standard mode. */
export const meetingsModeOperation: Operation<typeof modeInput, typeof modeOutput> = {
  name: 'meetings.mode',
  description:
    'Attend one coming or running meeting as a networking event (networking) or as an ordinary meeting (standard). In networking mode the receptionist posts your approved intro once per room when the room is invited to introduce itself, and holds the contacts it finds as drafts afterwards.',
  input: modeInput,
  output: modeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: ({ mode }) => mode === 'networking',
    describe: ({ slug, id }) =>
      `Have ${slug} attend meeting ${id} as a networking event: it may post your intro once in each room.`,
    scriptable: true,
  },
  async handler(ctx, { slug, id, mode }) {
    const result = await meetingsOf(ctx).mode(ctx.home, slug, { id, mode }, changedBy(ctx));
    if (!result.ok) throw new RefusedOperationError(result.reason);
    return { id: result.id, mode: result.mode, changed: result.changed };
  },
};

const introInput = z.strictObject({ slug: slugField, id: recordIdField });
const introOutput = z.strictObject({ id: z.string(), posted: z.boolean() });

const answered = (result: MeetingIntroResult) => {
  if (!result.ok) throw new RefusedOperationError(result.reason);
  return { id: result.id, posted: result.posted };
};

const answering = (answer: IntroAnswer, mcp: boolean) =>
  ({
    input: introInput,
    output: introOutput,
    surfaces: { cli: true, api: true, mcp },
    slugArg: 'slug',
    scopes: ['write'],
    mutates: true,
    async handler(ctx: OperationContext, { slug, id }: z.infer<typeof introInput>) {
      const { typedConfirmation: _none, ...by } = changedBy(ctx);
      return answered(await meetingsOf(ctx).intro(ctx.home, slug, { id, answer }, by));
    },
  }) as const;

/** Posts the intro waiting in a meeting the receptionist is in now. */
export const meetingsIntroApproveOperation: Operation<typeof introInput, typeof introOutput> = {
  ...answering('approve', false),
  name: 'meetings.intro.approve',
  description:
    'Post your approved intro in the meeting chat, where the receptionist was invited to and is waiting for your word. It needs the running service. The ask lapses after 10 minutes or when the receptionist changes room.',
};

/** Lets the intro waiting in a meeting go unposted. */
export const meetingsIntroDeclineOperation: Operation<typeof introInput, typeof introOutput> = {
  ...answering('decline', true),
  name: 'meetings.intro.decline',
  description:
    'Do not post your intro where the receptionist was invited to; it is not asked again in that room. It needs the running service.',
};

export const MEETINGS_NETWORKING_OPERATIONS = [
  meetingsModeOperation,
  meetingsIntroApproveOperation,
  meetingsIntroDeclineOperation,
] as const;
