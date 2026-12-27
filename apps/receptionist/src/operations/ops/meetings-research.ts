// meetings.research (PANT-3342): one coming meeting's override of the role's research settings, or clearing it.
// Whatever lets more of the brief reach the conversation is protected (D41): over the API and MCP it waits for a
// person's approval, and at the CLI a person confirms it. Only the lowest values (off, basic, no drive) go straight
// through, since they can never raise anything.
import { z } from 'zod';
import { readMeetingResearch, writeMeetingResearch } from '../../meetings/research.js';
import { RESEARCH_DEPTHS, RESEARCH_IN_CALLS, type ResearchOverride } from '../../settings/research.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { byName, settingWords } from './plain-words.js';
import { recordIdField } from './records.js';

const input = z
  .strictObject({
    slug: slugField,
    id: recordIdField,
    in_calls: z.enum(RESEARCH_IN_CALLS).optional(),
    depth: z.enum(RESEARCH_DEPTHS).optional(),
    drive: z.boolean().optional(),
    /** Back to the role's settings. */
    clear: z.boolean().optional(),
  })
  .refine(
    (given) =>
      (given.in_calls !== undefined || given.depth !== undefined || given.drive !== undefined) !==
      (given.clear === true),
    { message: 'pass in_calls, depth or drive, or clear, not both' },
  );

const output = z.strictObject({
  receptionist: z.string(),
  id: z.string(),
  /** The override now held; null when the role's settings answer. */
  research: z
    .strictObject({
      in_calls: z.enum(RESEARCH_IN_CALLS).optional(),
      depth: z.enum(RESEARCH_DEPTHS).optional(),
      drive: z.boolean().optional(),
    })
    .nullable(),
});

type Input = z.infer<typeof input>;

const overrideOf = ({ in_calls, depth, drive }: Input): ResearchOverride => ({
  ...(in_calls === undefined ? {} : { in_calls }),
  ...(depth === undefined ? {} : { depth }),
  ...(drive === undefined ? {} : { drive }),
});

/** True when the input can only lower: every value given is the lowest, and nothing is cleared. */
const onlyLowers = (given: Input): boolean =>
  given.clear !== true &&
  (given.in_calls === undefined || given.in_calls === 'off') &&
  (given.depth === undefined || given.depth === 'basic') &&
  (given.drive === undefined || !given.drive);

function described(given: Input): string {
  if (given.clear === true)
    return `Have ${given.slug} use its usual research settings again in one meeting (${given.id}).`;
  const { in_calls, depth, drive } = given;
  const parts = [
    ...(in_calls === undefined ? [] : [`research on the guest in the call: ${settingWords(in_calls)}`]),
    ...(depth === undefined ? [] : [`how far it looks: ${depth}`]),
    ...(drive === undefined ? [] : [drive ? 'it may suggest work from it' : 'it suggests no work from it']),
  ];
  return `For ${given.slug} in one meeting (${given.id}): ${parts.join('; ')}.`;
}

export const meetingsResearchOperation: Operation<typeof input, typeof output> = {
  name: 'meetings.research',
  description:
    "Override the role's research settings (in_calls, depth, drive) for one coming meeting of a receptionist, or clear the override. Only public findings from the booking's brief are ever used. Anything other than off, basic or no drive waits for a person's approval at the terminal.",
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalRequiredWhen: (given) => !onlyLowers(given),
  approvalRequiredWhenLabel: 'in_calls other than off, depth deep, drive on, or clearing the override',
  approvalSummary: byName(described),
  confirm: {
    required: () => true,
    describe: described,
    scriptable: onlyLowers,
  },
  async handler(ctx, given) {
    const file = await openReceptionistFile(ctx.home, given.slug);
    try {
      const override = given.clear === true ? null : overrideOf(given);
      if (!(await writeMeetingResearch(file.store, given.id, override))) {
        throw new OperationError(
          `${given.slug} has no meeting ${given.id}; copy the id from cardea meetings list ${given.slug}.`,
        );
      }
      return {
        receptionist: given.slug,
        id: given.id,
        research: (await readMeetingResearch(file.store, given.id)) ?? null,
      };
    } finally {
      await file.close();
    }
  },
};
