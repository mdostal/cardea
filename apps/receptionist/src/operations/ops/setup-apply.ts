import { Secret } from '@cardea/conversation';
import { z } from 'zod';
import { MEET_BROWSER_ID, MeetBrowserSettingsSchema } from '../../adapters/index.js';
import { isInitialised, listReceptionists } from '../../core/init.js';
import { DEFAULT_STORAGE_ADAPTER } from '../../settings/install.js';
import { defaultSettings } from '../../settings/presets.js';
import { type ScriptedChoices, settingsDocument } from '../../settings/schema.js';
import { withChoices } from '../../settings/service.js';
import { isTokenShaped } from '../../wizard/answers.js';
import { applyWizard, planSetup } from '../../wizard/apply.js';
import { readRolesOnFile } from '../../wizard/roles-on-file.js';
import { runWizard, type WizardApplyInput } from '../../wizard/runner.js';
import { secretFieldOf, secretFields } from '../../wizard/secret-fields.js';
import { roleChoicesOf } from '../../wizard/steps/roles.js';
import { RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, Operation, SetupBy } from '../types.js';
import { slugField } from './fields.js';
import { nameInText } from './plain-words.js';
import { answerValue } from './setup.js';

const schema = settingsDocument.shape;
const input = z.strictObject({
  slug: slugField,
  answers: z.record(
    z
      .string()
      .regex(/^[a-zA-Z0-9_.-]+$/)
      .max(160),
    answerValue,
  ),
  meetings: schema.meetings.unwrap().omit({ joiners: true, operator_address: true }).optional(),
  joiner: z
    .strictObject({ adapter: z.literal(MEET_BROWSER_ID), settings: MeetBrowserSettingsSchema.optional() })
    .optional(),
  booking: schema.booking.unwrap().omit({ event_type: true, time_zone: true }).optional(),
  level: schema.level.optional(),
  may_respond: z.boolean().optional(),
  secrets: z.array(z.string().max(160)).max(64).optional(),
});
type Input = z.infer<typeof input>;
const output = z.strictObject({ slug: z.string(), changed: z.boolean(), summary: z.string() });
const by: SetupBy = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' };
function refuse(message: string): never {
  throw new RefusedOperationError(message);
}
function show(value: unknown) {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

async function prepare({ home, services }: ApprovalCheck, data: Input, typed?: ReadonlyMap<string, Secret>) {
  const registry = services.wizard?.registry;
  if (!registry) return refuse('Setup wizard unavailable.');
  const names = data.secrets ?? [];
  const known = secretFields(registry);
  if (new Set(names).size !== names.length || names.some((name) => !known.has(name)))
    refuse('List each requested secret field once.');
  for (const [key, value] of Object.entries(data.answers)) {
    if (
      key === 'slug' ||
      key.endsWith('_FILE') ||
      secretFieldOf(known, key) ||
      (typeof value === 'string' && isTokenShaped(value))
    )
      refuse('Use the top-level slug and enter protected values only at the terminal.');
  }
  const answers = { ...data.answers, slug: data.slug } as Record<string, string | boolean>;
  if (answers['adapters.calendar'] && answers['adapters.calendar'] !== 'none') {
    for (const field of ['select', 'invite_address', 'opening_line'] as const) {
      const value = data.meetings?.[field];
      if (value === undefined) continue;
      const key = `meetings.${field}`;
      if (answers[key] !== undefined && answers[key] !== value) refuse('Conflicting invitation settings.');
      answers[key] = value;
    }
  }
  const scripted: ScriptedChoices = {
    ...(data.level ? { level: data.level } : {}),
    ...(data.may_respond === undefined ? {} : { may_respond: data.may_respond }),
    ...(data.booking ? { booking: data.booking } : {}),
    ...(data.meetings || data.joiner
      ? {
          meetings: {
            ...data.meetings,
            ...(data.joiner ? { joiners: [{ id: data.joiner.adapter, settings: data.joiner.settings ?? {} }] } : {}),
          },
        }
      : {}),
  };
  const onFile = await readRolesOnFile(home);
  // Only planSetup sees placeholders. Never pass one to the writer.
  let run: WizardApplyInput | undefined;
  const result = await runWizard({
    registry,
    scripted: true,
    answers,
    roles: onFile,
    secrets: typed ?? new Map(names.map((name) => [name, Secret.of('pending-terminal-entry')])),
    apply: async (candidate) => {
      run = candidate;
      return { ok: true };
    },
  });
  if (!result.ok || !run || run.secrets.size !== names.length)
    return refuse('Invalid or incomplete wizard answers or secret names. Nothing changed.');
  const plan = planSetup(registry, run, by, onFile);
  if (!plan.ok) return refuse(plan.reason);
  if (plan.storage.adapter !== DEFAULT_STORAGE_ADAPTER) refuse('Configure install storage separately.');
  if (plan.phone) refuse('Set up a phone line separately.');
  const { brand, blurb, type, choices } = plan.receptionist;
  const { document } = withChoices(defaultSettings(type), data.slug, { ...choices, scripted });
  if (!settingsDocument.safeParse(document).success) refuse('Invalid combined settings.');
  const rows = isInitialised(home) ? await listReceptionists(home) : [];
  const exists = rows.some((row) => row.slug === data.slug);
  const lines: string[] = [];
  const decisions: string[] = [];
  function add(key: string, value: unknown, decision = false) {
    if (value === undefined) return;
    const line = `${key} : unset -> ${show(value)}`;
    lines.push(line);
    if (decision) decisions.push(line);
  }
  add('brand', brand);
  add('blurb', blurb);
  add('type', type);
  add('level', document.level, true);
  for (const group of [
    'adapters',
    'response_rules',
    'recording',
    'retention',
    'meetings',
    'booking',
    'brain',
    'persona',
    'context_asks',
    'room_sound',
  ] as const) {
    for (const [key, value] of Object.entries(document[group] ?? {})) {
      if (value === null || key === 'version') continue;
      add(
        `${group}.${key}`,
        value,
        group !== 'booking' &&
          group !== 'retention' &&
          group !== 'room_sound' &&
          (group !== 'meetings' || key === 'joiners'),
      );
    }
  }
  add('chattiness', document.chattiness, true);
  add('knowledge.levels', document.knowledge?.levels, true);
  // Every role of the run and who does it, and each assistant it stores (PANT-3395): all of it is reviewed here.
  for (const assistant of plan.assistants.filter((one) => !one.stored))
    add(`assistant.${assistant.slug}`, { name: assistant.name, ...assistant.personality }, true);
  if (plan.role.assistant !== data.slug) add('role.assistant', plan.role.assistant, true);
  if (plan.role.allowed.length > 0) add('role.allowed', plan.role.allowed, true);
  for (const role of roleChoicesOf(run.answers, onFile).slice(1))
    add(
      `role.${role.slug}`,
      { audience: role.audience, assistant: role.assistant, allowed: role.allowed, knowledge: role.knowledge ?? 'own' },
      true,
    );
  add('character', plan.characterImport, true);
  for (const secret of plan.secrets) if (!names.includes(secret.field)) add(secret.field, 'copy from wizard key', true);
  for (const name of names) add(name, 'enter at terminal', true);
  const summary = exists
    ? `No changes. ${data.slug} already exists.`
    : `Create a receptionist for ${nameInText(brand)} (${data.slug})\n${lines.join('\n')}`;
  return {
    registry,
    run,
    scripted,
    exists,
    summary,
    mode: rows.length ? ('add' as const) : ('init' as const),
    decisions: exists ? [] : decisions,
    fields: exists ? [] : names.map((name) => ({ name, label: name, required: true })),
  };
}

export const setupApplyOperation: Operation<typeof input, typeof output> = {
  name: 'setup.apply',
  description: 'Create a receptionist from reviewed setup answers. Enter secrets only at the terminal.',
  input,
  output,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  confirm: { required: () => true, describe: () => 'Review scripted setup.', scriptable: false, batch: prepare },
  async handler(ctx, data) {
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt') return refuse('Setup requires terminal approval.');
    const preview = await prepare(ctx, data);
    if (preview.exists) return { slug: data.slug, changed: false, summary: preview.summary };
    const plan = await prepare(ctx, data, ctx.secrets ?? new Map());
    if (plan.exists) return refuse('Setup changed. Try again.');
    const applied = await applyWizard(
      { home: ctx.home, registry: plan.registry, mode: plan.mode, by, scripted: plan.scripted },
      plan.run,
    );
    if (!applied.ok) return refuse(applied.reason);
    const changed = applied.created.includes('receptionist');
    return { slug: data.slug, changed, summary: changed ? plan.summary : 'No changes.' };
  },
};
