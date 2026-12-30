// `settings.forward.list|set` (PANT-3738, D152): the phones callers are put through to, on every surface.
//
// Changing them decides where a stranger's call goes, so it takes a person: at the terminal, or signed in to the page.
// An API or MCP client only makes a pending approval. Numbers are masked in a list without `read_sensitive`, in the
// approval's summary and in every refusal; only the person who decides sees a new number whole, because the last two
// digits alone would let a wrong number pass for the right one.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { masked } from '../../operator-call/number.js';
import { readOperatorPhone } from '../../operator-call/store.js';
import { listExistingNumbers } from '../../phone/existing-numbers.js';
import {
  type AskedTarget,
  askedTargets,
  checkedNumber,
  countryOf,
  DEFAULT_OWN_LABEL,
  type NumberFacts,
  plannedTargets,
  targetsFromText,
} from '../../phone/forward-plan.js';
import type { ForwardTarget } from '../../screening/config.js';
import { openReceptionistFile } from '../../store/receptionist-store.js';
import { RefusedOperationError } from '../registry.js';
import {
  type ApprovalCheck,
  type ChangeBy,
  type ForwardTargetSettings,
  maySeeSensitive,
  type Operation,
  type OperationContext,
  type OperationServices,
} from '../types.js';
import { slugField } from './fields.js';
import { byName } from './plain-words.js';

/** The settings behind these operations; a build without them has no phones to list. */
function forwards(services: OperationServices): ForwardTargetSettings {
  const { showForwardTargets, setForwardTargets } = services;
  if (showForwardTargets === undefined || setForwardTargets === undefined)
    throw new RefusedOperationError('This build has no phone path wired.');
  return { showForwardTargets, setForwardTargets };
}

const targetView = z.strictObject({
  id: z.string(),
  label: untrusted(z.string(), { source: 'operator' }),
  /** The operator's own confirmed phone, kept as a reference and never as a number. */
  own: z.boolean(),
  /** The last two digits; null while the operator's own phone is not confirmed. */
  masked: z.string().nullable(),
  /** The whole number, only with `read_sensitive`. */
  number: z.string().nullable(),
  /** False while it is skipped: it is the operator's own phone, and none is confirmed. */
  reachable: z.boolean(),
});

const listInput = z.strictObject({ slug: slugField });
const listOutput = z.strictObject({
  receptionist: z.string(),
  targets: z.array(targetView),
  /** The operator's own confirmed phone, masked, which `mine` names; null when none is confirmed. */
  own_phone: z.string().nullable(),
  next: z.string(),
});

const setCommand = (slug: string) => `cardea settings forward set ${slug} --targets "the owner=mine"`;

/** Shows where callers are put through to. */
export const settingsForwardListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'settings.forward.list',
  description:
    'List the phones a receptionist puts callers through to, in the order they are tried: what each is called and its number, masked without read_sensitive.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const [stored, own] = await Promise.all([
      forwards(ctx.services).showForwardTargets(ctx.home, slug),
      readOperatorPhone(ctx.home).then((phone) => phone.number),
    ]);
    if (!stored.ok) throw new RefusedOperationError(stored.reason);
    const whole = maySeeSensitive(ctx);
    return {
      receptionist: slug,
      targets: stored.targets.map((target) => {
        const number = target.own ? own : (target.e164 ?? null);
        return {
          id: target.id,
          label: target.label,
          own: target.own === true,
          masked: number === null ? null : masked(number),
          number: whole ? number : null,
          reachable: number !== null,
        };
      }),
      own_phone: own === null ? null : masked(own),
      next: setCommand(slug),
    };
  },
};

const setInput = z.strictObject({
  slug: slugField,
  /** The whole list, in the order the phones are tried. */
  targets: z.preprocess(targetsFromText, askedTargets),
  /** A new number may be in another country than the receptionist's own number. */
  abroad: z.boolean().optional(),
});
type SetInput = z.infer<typeof setInput>;

const setOutput = z.strictObject({
  receptionist: z.string(),
  setting: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
});

const phoneOf = (target: AskedTarget | ForwardTarget): string => {
  if (target.own) return 'your own phone';
  const number = 'number' in target ? target.number : (target as ForwardTarget).e164;
  return number === undefined ? '' : masked(number.replace(/\D/g, ''));
};
const said = (label: string | undefined, phone: string): string =>
  phone === '' ? (label ?? '') : `${label} (${phone})`;

/** The list as asked for, from the input alone; a phone that is kept goes by its id. */
const askedText = ({ slug, targets }: SetInput): string =>
  targets.length === 0
    ? `${slug} puts callers through to nobody any more.`
    : `${slug} puts callers through to: ${targets
        .map((target) =>
          target.id === undefined
            ? said(target.label ?? DEFAULT_OWN_LABEL, phoneOf(target))
            : (target.label ?? `${target.id}, as it is`),
        )
        .join('; then ')}.`;

const listText = (targets: readonly ForwardTarget[]): string =>
  targets.length === 0 ? 'nobody' : targets.map((target) => said(target.label, phoneOf(target))).join('; ');

/** What new numbers are checked against: every number of this install, and the country of this receptionist's own. */
async function factsFor(check: Pick<ApprovalCheck, 'home' | 'services'>, input: SetInput): Promise<NumberFacts> {
  const { home, services } = check;
  const answering = new Set<string>();
  let country: string | undefined;
  for (const { slug } of await services.listReceptionists(home)) {
    const own = (await services.existingNumbers?.line(home, slug))?.e164;
    if (own !== undefined) answering.add(own);
    if (own !== undefined && slug === input.slug) country = countryOf(own);
    const file = await openReceptionistFile(home, slug);
    try {
      for (const line of await listExistingNumbers(file.store)) if (line.state !== 'retired') answering.add(line.e164);
    } finally {
      await file.close();
    }
  }
  return { answering, country, abroad: input.abroad === true };
}

/** The list with every new number checked and in one form, or why it is refused. */
async function checkedTargets(
  check: Pick<ApprovalCheck, 'home' | 'services'>,
  input: SetInput,
): Promise<{ targets: readonly AskedTarget[] } | { reason: string }> {
  if (input.targets.some(({ own }) => own) && (await readOperatorPhone(check.home)).number === null)
    return { reason: 'Your own phone is not confirmed yet. Confirm it on the page first; Cardea calls it once.' };
  const facts = input.targets.some(({ number }) => number !== undefined) ? await factsFor(check, input) : undefined;
  const targets: AskedTarget[] = [];
  for (const target of input.targets) {
    if (target.number === undefined || facts === undefined) {
      targets.push(target);
      continue;
    }
    const number = checkedNumber(target.number, facts);
    if ('reason' in number) return number;
    targets.push({ ...target, number: number.e164 });
  }
  const stored = await forwards(check.services).showForwardTargets(check.home, input.slug);
  if (!stored.ok) return stored;
  const plan = plannedTargets(targets, stored.targets);
  return plan.ok ? { targets } : plan;
}

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

/** Replaces the list of phones. */
export const settingsForwardSetOperation: Operation<typeof setInput, typeof setOutput> = {
  name: 'settings.forward.set',
  description:
    'Set the phones a receptionist puts callers through to, as the whole list in the order they are tried, at most three. Each is a number with what the assistant calls it, the operator’s own confirmed phone (own), or the id of one already on the list, which keeps it. A person approves every change; a new phone proves itself on its first call, by pressing 1.',
  input: setInput,
  output: setOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async precheck(check, input) {
    const result = await checkedTargets(check, input);
    return 'reason' in result ? result.reason : undefined;
  },
  approvalSummary: byName(askedText),
  approvalDetails: ({ targets }) =>
    targets.flatMap(({ label, number }) => (number === undefined ? [] : [`New phone: ${label}, ${number}`])),
  async approvalTarget(check, { slug }) {
    const stored = await forwards(check.services).showForwardTargets(check.home, slug);
    return stored.ok ? { name: `where callers are put through (${slug})`, value: listText(stored.targets) } : undefined;
  },
  confirm: {
    required: () => true,
    describe: askedText,
    scriptable: false,
  },
  async handler(ctx, input) {
    const checked = await checkedTargets(ctx, input);
    if ('reason' in checked) throw new RefusedOperationError(checked.reason);
    const result = await forwards(ctx.services).setForwardTargets(
      ctx.home,
      { slug: input.slug, targets: checked.targets },
      changedBy(ctx),
    );
    if (!result.ok) throw new RefusedOperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return { receptionist, setting, changed, revision, next: `cardea settings forward list ${receptionist}` };
  },
};

export const FORWARD_OPERATIONS = [settingsForwardListOperation, settingsForwardSetOperation] as const;
