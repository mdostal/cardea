// Calendar policy operations (S13.5, PANT-2938, D10, D27, D41):
// - `policy.import` replaces one receptionist's calendar policy with the one in a YAML file. It is
//   approval-required: at the terminal a person confirms it; over the API and MCP it only creates a
//   pending approval, which stores the text as it was sent, so what is approved is what is imported.
// - `policy.show` reads the policy back. Links and the reasons beside blocks are the operator's own
//   text and go out under `untrusted`.
import { z } from 'zod';
import { untrusted } from '../../control/untrusted.js';
import { catalogue } from '../../knowledge/catalogue.js';
import {
  BOOKING_TIERS,
  type CalendarPolicy,
  POLICY_FALLBACKS,
  POLICY_FILE_MAX_BYTES,
  type PolicyWindow,
  parseCalendarPolicy,
  readCalendarPolicy,
  tiersOf,
  WEEKDAYS,
  writeCalendarPolicy,
} from '../../policy/index.js';
import { openSystemStore } from '../../store/system-store.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { Operation } from '../types.js';
import { slugField } from './fields.js';
import { byName, settingWords } from './plain-words.js';

const yamlField = z
  .string()
  .min(1, 'the policy file is empty')
  .refine((text) => Buffer.byteLength(text, 'utf8') <= POLICY_FILE_MAX_BYTES, {
    message: `the policy file is larger than ${POLICY_FILE_MAX_BYTES} bytes`,
  });

const windowOutput = z.strictObject({
  days: z.array(z.enum(WEEKDAYS)),
  start: z.string(),
  end: z.string(),
  reason: untrusted(z.string(), { source: 'operator' }).nullable(),
});

const tierOutput = z.strictObject({
  tier: z.enum(BOOKING_TIERS),
  levels: z.array(z.string()),
  link: untrusted(z.string(), { source: 'operator' }).nullable(),
  other_links: z.number().int().nonnegative(),
});

const policyOutput = z.strictObject({
  time_zone: z.string(),
  segment_minutes: z.number().int(),
  hard_blocks: z.array(windowOutput),
  approval_only: z.array(windowOutput),
  tiers: z.array(tierOutput),
  evening_window: z.strictObject({ start: z.string(), end: z.string() }).nullable(),
  fallbacks: z.array(z.enum(POLICY_FALLBACKS)),
  screener_call_min_lead_days: z.number().int(),
});

const presentWindow = (w: PolicyWindow) => ({
  days: [...w.days],
  start: w.start,
  end: w.end,
  reason: w.reason ?? null,
});

function present(policy: CalendarPolicy): z.infer<typeof policyOutput> {
  return {
    time_zone: policy.time_zone,
    segment_minutes: policy.segment_minutes,
    hard_blocks: policy.hard_blocks.map(presentWindow),
    approval_only: policy.approval_only.map(presentWindow),
    tiers: tiersOf(policy).map(([tier, t]) => ({
      tier,
      levels: [...t.levels],
      link: t.link ?? null,
      other_links: t.other_links.length,
    })),
    evening_window: policy.evening_window ?? null,
    fallbacks: [...policy.fallbacks],
    screener_call_min_lead_days: policy.screener_call_min_lead_days,
  };
}

/** What an approval or the terminal shows before the import: counts and level ids, never a link or a reason. */
function describeImport(slug: string, yaml: string): string {
  const parsed = parseCalendarPolicy(yaml);
  if (!parsed.ok) return `Change when ${slug} may book. The file does not pass the checks; nothing will change.`;
  const p = parsed.policy;
  const tiers = tiersOf(p)
    .map(
      ([tier, t]) =>
        `${settingWords(tier)} (${t.levels.length === 0 ? 'nobody named' : t.levels.join(', ')}${t.link ? ', with a booking page' : ''})`,
    )
    .join('; ');
  return [
    `Change when ${slug} may book: time zone ${p.time_zone}, ${p.hard_blocks.length} time(s) never booked,`,
    `${p.approval_only.length} time(s) only with your yes, steps of ${p.segment_minutes} minutes. Who may book: ${tiers}.`,
    'A booking page goes only to people checked to belong to its group; everyone else gets the page for outsiders.',
  ].join(' ');
}

async function installLevelIds(home: Parameters<typeof openSystemStore>[0]): Promise<Set<string>> {
  const sys = await openSystemStore(home);
  try {
    return new Set(catalogue((await sys.installSettings()).knowledge_levels).map((level) => level.id));
  } finally {
    await sys.close();
  }
}

const importInput = z.strictObject({ slug: slugField, yaml: yamlField });
const importOutput = z.strictObject({
  receptionist: z.string(),
  imported_at: z.string(),
  policy: policyOutput,
  next: z.string(),
});

export const policyImportOperation: Operation<typeof importInput, typeof importOutput> = {
  name: 'policy.import',
  description:
    "Replace a receptionist's calendar policy (time zone, hard blocks, approval-only windows, booking tiers and their pages, segment size, fallbacks) with the one in a YAML file. A person approves it at the terminal; over the API and MCP this creates a pending approval and nothing changes until it is approved.",
  input: importInput,
  output: importOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(({ slug, yaml }: z.infer<typeof importInput>) => describeImport(slug, yaml)),
  confirm: {
    required: () => true,
    describe: ({ slug, yaml }) => describeImport(slug, yaml),
    scriptable: false,
  },
  async handler(ctx, { slug, yaml }) {
    const parsed = parseCalendarPolicy(yaml);
    if (!parsed.ok) throw new OperationError(`The calendar policy was not imported:\n${parsed.problems.join('\n')}`);
    const known = await installLevelIds(ctx.home);
    const unknown = tiersOf(parsed.policy).flatMap(([, t]) => t.levels.filter((id) => !known.has(id)));
    if (unknown.length > 0)
      throw new RefusedOperationError(
        `The calendar policy was not imported: unknown knowledge level(s) ${[...new Set(unknown)].join(', ')}. Known levels: ${[...known].join(', ')}.`,
      );
    const stored = writeCalendarPolicy(ctx.home, slug, parsed.policy, {
      now: new Date(),
      ...(ctx.approvalId === undefined ? {} : { approvalId: ctx.approvalId }),
    });
    return {
      receptionist: slug,
      imported_at: stored.imported_at,
      policy: present(stored.policy),
      next: `cardea policy show ${slug}`,
    };
  },
};

const showInput = z.strictObject({ slug: slugField });
const showOutput = z.strictObject({
  receptionist: z.string(),
  imported: z.boolean(),
  imported_at: z.string().nullable(),
  policy: policyOutput.nullable(),
  next: z.string(),
});

export const policyShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'policy.show',
  description:
    "Show a receptionist's calendar policy: time zone, hard blocks, approval-only windows, booking tiers with their levels and pages, segment size and fallbacks.",
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const stored = readCalendarPolicy(ctx.home, slug);
    return {
      receptionist: slug,
      imported: stored !== undefined,
      imported_at: stored?.imported_at ?? null,
      policy: stored === undefined ? null : present(stored.policy),
      next:
        stored === undefined
          ? `cardea policy import ${slug} --file <policy.yaml> (see examples/calendar-policy.example.yaml)`
          : `cardea policy import ${slug} --file <policy.yaml> to replace it`,
    };
  },
};

export const POLICY_OPERATIONS = [policyImportOperation, policyShowOperation] as const;
