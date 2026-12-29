// `receptionist.answers_for` (PANT-4260): changes the company, or the person, a receptionist answers for, in either
// direction and at any time. Callers hear the change, so a person approves it, at the terminal or signed in to the
// page; an API or MCP client only makes a pending approval. Nothing else of the receptionist changes: its knowledge,
// its contacts, its calls and every line somebody wrote stay.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { isPersonal, personalBrand, SOMEBODY, spokenName } from '../../store/answers-for.js';
import { RefusedOperationError } from '../registry.js';
import { type ApprovalCheck, type ChangeBy, mayReach, type Operation, type OperationContext } from '../types.js';
import { companyKey } from './conversations.js';
import { slugField } from './fields.js';
import { byName, nameInText } from './plain-words.js';

const input = z.strictObject({
  slug: slugField,
  /** For a person and not a company; `name` may then be left out. */
  personal: z.boolean().default(false),
  name: z.string().trim().max(60).default(''),
  /** Every receptionist that answers for the same one now changes with it, so that they stay together. */
  together: z.boolean().default(false),
});
type Input = z.infer<typeof input>;

const output = z.strictObject({
  receptionist: z.string(),
  answers_for: untrusted(z.string(), { source: 'operator' }),
  personal: z.boolean(),
  /** The receptionists that changed; none when it was so already. */
  changed: z.array(z.string()),
});

const NEEDS_NAME = 'Give the name of the company, or choose Personal.';

/** What is stored for the choice. A company typed as "Personal: Ann" is the personal choice in words. */
function brandOf({ personal, name }: Input): string | undefined {
  if (personal) return personalBrand(isPersonal(name) ? name.replace(/^personal\s*:?\s*/iu, '') : name);
  if (name === '') return undefined;
  return name;
}

function said(wanted: Input): string {
  const brand = brandOf(wanted) ?? '';
  const all = wanted.together ? ', with every other receptionist that answers for the same one' : '';
  const heard = spokenName(brand);
  return isPersonal(brand)
    ? `${wanted.slug} answers for a person, not a company${heard === SOMEBODY ? '' : `: ${nameInText(heard)}`}${all}. Callers hear the change.`
    : `${wanted.slug} answers for the company ${nameInText(brand)}${all}. Callers hear the change.`;
}

/** The receptionists the change is for, in reach of whoever asks. */
async function chosen(ctx: Pick<ApprovalCheck, 'home' | 'services'> & Partial<OperationContext>, wanted: Input) {
  const rows = await ctx.services.listReceptionists(ctx.home);
  const own = rows.find((row) => row.slug === wanted.slug);
  if (own === undefined) throw new RefusedOperationError(`There is no receptionist ${wanted.slug}.`);
  if (!wanted.together) return [own];
  const key = companyKey(own.brand);
  return rows.filter((row) => companyKey(row.brand) === key);
}

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

export const receptionistAnswersForOperation: Operation<typeof input, typeof output> = {
  name: 'receptionist.answers_for',
  description:
    'Change whom a receptionist answers for: a company by its name, or a person (personal, with an optional name). It can be changed back at any time; its knowledge, contacts, calls and the lines somebody wrote stay. With together, every receptionist that answers for the same one now changes too. A person approves it.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async precheck(_check, wanted) {
    return brandOf(wanted) === undefined ? NEEDS_NAME : undefined;
  },
  approvalSummary: byName(said),
  async approvalTarget(check, wanted) {
    const own = (await check.services.listReceptionists(check.home)).find((row) => row.slug === wanted.slug);
    return own && { name: `whom it answers for (${wanted.slug})`, value: own.brand };
  },
  confirm: { required: () => true, describe: said, scriptable: false },
  async handler(ctx, wanted) {
    const brand = brandOf(wanted);
    if (brand === undefined) throw new RefusedOperationError(NEEDS_NAME);
    const { setAnswersFor } = ctx.services;
    if (setAnswersFor === undefined) throw new RefusedOperationError('This build cannot change it.');
    const rows = await chosen(ctx, wanted);
    if (rows.some((row) => !mayReach(ctx, row.slug)))
      throw new RefusedOperationError('Some receptionists that answer for the same one are not yours to change.');
    const changed: string[] = [];
    for (const row of rows) {
      const result = await setAnswersFor(ctx.home, { slug: row.slug, brand }, changedBy(ctx));
      if (!result.ok) throw new RefusedOperationError(result.reason);
      if (result.changed) changed.push(row.slug);
    }
    return { receptionist: wanted.slug, answers_for: brand, personal: isPersonal(brand), changed };
  },
};
