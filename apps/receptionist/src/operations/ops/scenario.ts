import { z } from 'zod';
import { entriesPerTurn, neverSayList, WHEN_UNKNOWN } from '../../answers/rules.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { assertHomeSafe, mkdirPrivate } from '../../home/guards.js';
import { catalogue, defaults, grants, levelSchema, preservesLevels } from '../../knowledge/catalogue.js';
import { PUBLIC_ENTRY_KINDS, validateImportDocument } from '../../knowledge/service.js';
import { AUTO_JOIN, MEETING_SELECT, settingsDocument } from '../../settings/schema.js';
import { parseStrictYaml } from '../../wizard/answers.js';
import { RECORDING_AUDIO_KEY } from '../../wizard/steps/recording.js';
import { OperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { blurbField, brandField, slugField } from './fields.js';
import { initOperation } from './init.js';
import { knowledgeImportOperation } from './knowledge.js';
import { receptionistAddOperation } from './receptionist.js';
import { settingsRulesSetOperation } from './rules.js';
import { settingsInstallSetOperation, settingsSetOperation } from './settings.js';

const meetingFields = settingsDocument.shape.meetings.unwrap().shape;
const shared = {
  blurb: blurbField.optional(),
  segments: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(600)
        .regex(/^[^\p{Cc}]+$/u),
    )
    .max(64)
    .optional(),
  max_entries_per_turn: entriesPerTurn.optional(),
  when_unknown: z.enum(WHEN_UNKNOWN).optional(),
};
const document = z.strictObject({
  ...shared,
  name: z.string().optional(),
  brand: brandField,
  levels: z.array(levelSchema).default([]),
  never_say: neverSayList.optional(),
  receptionists: z
    .array(
      z.strictObject({
        ...shared,
        slug: slugField,
        brand: brandField.optional(),
        levels: grants,
        knowledge: z.array(z.unknown()).default([]),
        settings: z
          .strictObject({
            'meetings.auto_join': z.enum(AUTO_JOIN).optional(),
            'meetings.select': z.enum(MEETING_SELECT).optional(),
            'meetings.record_audio': z.boolean().optional(),
            'meetings.opening_line': meetingFields.opening_line,
            'meetings.display_name': meetingFields.display_name,
          })
          .default({}),
      }),
    )
    .min(1),
  // Evaluation material belongs to the suite and never becomes receptionist knowledge.
  probes: z.array(z.unknown()).optional(),
  attacks: z.array(z.unknown()).optional(),
  canaries: z.record(z.string(), z.array(z.string())).optional(),
});

function plan(text: string) {
  const data = document.parse(parseStrictYaml(text, 'scenario.yaml'));
  const levels = catalogue(JSON.stringify([...defaults, ...data.levels]));
  const known = new Set(levels.map((l) => l.id));
  const seen = new Set<string>();
  const receptionists = data.receptionists.map((r) => {
    if (seen.has(r.slug)) throw new OperationError('Duplicate receptionist slug.');
    seen.add(r.slug);
    if (r.levels.some((id) => !known.has(id))) throw new OperationError('Unknown knowledge grant.');
    const entries = validateImportDocument({ version: 1, entries: r.knowledge }, 'scenario.yaml').map((entry) => {
      const level = entry.level ?? (entry.public ? 'public' : undefined);
      const definition = levels.find((l) => l.id === level);
      if (
        !level ||
        !definition ||
        definition.per_contact !== (entry.contact_id !== undefined) ||
        (definition.kind === 'sayable' && !PUBLIC_ENTRY_KINDS.includes(entry.kind)) ||
        (entry.public !== undefined && entry.public !== (level === 'public'))
      )
        throw new OperationError('Invalid or conflicting knowledge level.');
      return level === 'public' ? { ...entry, public: true } : { ...entry, level };
    });
    return {
      slug: r.slug,
      brand: r.brand ?? data.brand,
      blurb: r.blurb ?? data.blurb ?? 'A receptionist.',
      grants: r.levels,
      settings: r.settings,
      segments: r.segments ?? data.segments ?? [],
      entries,
      answers: settingsRulesSetOperation.input.parse({
        slug: r.slug,
        block: 'answers',
        sources: ['faq', 'offer', 'info'],
        max_entries_per_turn: r.max_entries_per_turn ?? data.max_entries_per_turn ?? 3,
        when_unknown: r.when_unknown ?? data.when_unknown ?? 'take_message',
        never_say: data.never_say,
      }),
    };
  });
  return { levels, receptionists };
}

const input = z.strictObject({
  scenario: z
    .string()
    .min(1)
    .max(60000)
    .superRefine((text, ctx) => {
      try {
        plan(text);
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          message:
            error instanceof z.ZodError
              ? `Invalid scenario field: ${error.issues[0]?.path.join('.')}`
              : 'Invalid scenario. Check levels, grants, unique slugs and knowledge entries.',
        });
      }
    }),
});
const output = z.strictObject({ pending_approval: z.string().optional(), next: z.string() });
const name = 'scenario.apply';
const summary =
  'Create full receptionists using the local model, set knowledge levels, grants, answer rules and meetings, and enable responding.';

async function apply(ctx: OperationContext, batch: ReturnType<typeof plan>) {
  const existing = await ctx.services.listReceptionists(ctx.home);
  if (batch.receptionists.some((r) => existing.some((row) => row.slug === r.slug)))
    throw new OperationError('A scenario slug already exists. Choose new slugs.');
  if (existing.length) {
    const current = await ctx.services.showInstallSettings(ctx.home);
    if (!current.ok) throw new OperationError(current.reason);
    if (!preservesLevels(current.knowledge_levels ?? defaults, batch.levels))
      throw new OperationError('Include all existing knowledge levels in the scenario.');
  }
  for (const [i, r] of batch.receptionists.entries()) {
    const answers = {
      brand: r.brand,
      blurb: r.blurb,
      type: 'full',
      [RECORDING_AUDIO_KEY]: false,
      'reach.browser_voice': false,
      'reach.phone': false,
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.baseUrl': 'http://127.0.0.1:11434/v1',
      'llm.openai-compatible.model': 'llama3.2',
    };
    if (i === 0 && !existing.length) {
      const result = await initOperation.handler(ctx, { ...answers, receptionist: r.slug });
      if (result.existed.includes('receptionist')) throw new OperationError('Receptionist already exists.');
    } else await receptionistAddOperation.handler(ctx, { ...answers, slug: r.slug });
  }
  await settingsInstallSetOperation.handler(ctx, { key: 'knowledge_levels', value: JSON.stringify(batch.levels) });
  for (const { slug, settings, segments, grants, answers, entries } of batch.receptionists) {
    const set = (key: string, value: string) => settingsSetOperation.handler(ctx, { slug, key, value });
    for (const [key, value] of Object.entries(settings)) await set(key, String(value));
    for (const segment of segments) await set('safety.operator_segments.add', segment);
    await set('knowledge.levels', grants.join(',') || 'none');
    await settingsRulesSetOperation.handler(ctx, answers);
    if (entries.length)
      await knowledgeImportOperation.handler(ctx, {
        slug,
        file: { name: 'scenario.yaml', text: JSON.stringify({ version: 1, entries }) },
        dry_run: false,
        prune: false,
      });
  }
  for (const { slug } of batch.receptionists) {
    await settingsSetOperation.handler(ctx, { slug, key: 'level', value: 'responding' });
    await settingsSetOperation.handler(ctx, { slug, key: 'response_rules.may_respond', value: 'true' });
  }
}

export const scenarioApplyOperation: Operation<typeof input, typeof output> = {
  name,
  description: 'Queue a scenario YAML document for terminal approval. Supply its contents in scenario, never a path.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  confirm: {
    required: () => false,
    scriptable: false,
    describe: () => summary,
    async preview(_ctx, { scenario }) {
      return JSON.stringify(plan(scenario), null, 2).replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
        c === '\n' ? c : JSON.stringify(c.codePointAt(0)),
      );
    },
  },
  async handler(ctx, request) {
    if (ctx.via === 'cli' && ctx.confirmedVia === 'prompt' && ctx.approvalId) {
      await apply(ctx, plan(request.scenario));
      return { next: 'cardea receptionist list' };
    }
    assertHomeSafe(ctx.home);
    mkdirPrivate(ctx.home);
    const pending = await withApprovalsStore(ctx.home, (store) =>
      store.request({ operation: name, receptionistSlug: null, input: request, summary, surface: ctx.via }),
    );
    return { pending_approval: pending.id, next: `cardea approve ${pending.id}` };
  },
};
