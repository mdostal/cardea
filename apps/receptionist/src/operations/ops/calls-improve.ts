// The improvement loop on the control surfaces (PANT-3316, D106). `calls.improve` runs the loop on a scored call;
// `calls.improve.accept` is a person agreeing to a proposal, `calls.improve.undo` puts an applied change back and
// `calls.improve.list` shows both. `calls.improve.apply` is the one approval that holds every protected change of
// a run: it applies only after a person approves it at the terminal (D41).
//
// What the loop drafted (the values and their reasons) is model text written from a call, so it reaches API and MCP
// clients only as marked data under `untrusted`. Undo is not gated: it puts back values the receptionist had, and
// is refused once a later change touched the same keys.
import { LlmError } from '@cardea/conversation';
import { z } from 'zod';
import { CallJudgeError } from '../../calls/judge.js';
import { JUDGE_AREAS, type JudgeArea, readJudgeInput } from '../../calls/judge-facts.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { CallImproveError, type CallImprover } from '../../core/call-improve.js';
import { type ImproveChange, ImproveUndoError, improveCall } from '../../core/improve.js';
import { acceptNeedsAPerson, IMPROVE_SETTING_KEYS, isImproveSettingKey } from '../../settings/improve.js';
import type { ImproveBy, ImproveStore, StoredProposal, StoredVersion } from '../../settings/improve-store.js';
import { SettingsError } from '../../settings/schema.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { receptionistOf } from './calls-judge.js';
import { slugField } from './fields.js';
import { byName, settingWords } from './plain-words.js';
import { recordIdField, summaryText } from './records.js';

const count = z.number().int();
const keyField = z.enum(IMPROVE_SETTING_KEYS);
const areaField = z.enum(JUDGE_AREAS as [JudgeArea, ...JudgeArea[]]);
const kindField = z.enum([
  'examples',
  'offer_wording',
  'question_order',
  'knowledge_drafts',
  'style_notes',
  'protected',
]);
const proposalField = z
  .string()
  .regex(/^p[1-9][0-9]{0,8}$/, 'a proposal id looks like p1; run cardea calls improve-list');
const versionField = z
  .string()
  .regex(/^v[1-9][0-9]{0,8}$/, 'a version id looks like v1; run cardea calls improve-list');

/** A value as JSON text; null when the setting was not set. */
const valueText = (value: unknown): string | null => (value === undefined ? null : JSON.stringify(value));

/**
 * The text a person approves, for the terminal only (PR #460 review, finding 2): each setting with what is stored now
 * and what it would become, word for word. JSON keeps a drafted line break or control character visible as an escape.
 */
async function changeText(
  ctx: OperationContext,
  slug: Slug,
  changes: readonly { key: string; after: unknown }[],
): Promise<string> {
  const live = await (await historyOf(ctx, slug)).read();
  return [
    'What callers would hear, word for word:',
    ...changes.map(
      ({ key, after }) =>
        `--- ${key}\n  now:     ${valueText(live[key]) ?? '(not set)'}\n  becomes: ${valueText(after) ?? '(not set)'}`,
    ),
  ].join('\n');
}

const changeShape = {
  setting: keyField,
  kind: kindField,
  area: areaField,
  /** The area's score before and in the replay. */
  from: count,
  to: count,
  before: summaryText().nullable(),
  after: summaryText(),
  why: summaryText(),
};

const formatChange = (change: ImproveChange) => ({
  setting: keyField.parse(change.key),
  kind: change.kind,
  area: change.area,
  from: Math.round(change.from),
  to: Math.round(change.to),
  before: valueText(change.before),
  after: valueText(change.after) ?? 'null',
  why: change.why,
});

const WHY: Readonly<Record<LlmError['kind'], string>> = {
  auth: 'its key is missing or was rejected',
  rate_limit: 'the provider is limiting this key',
  timeout: 'it did not answer in time',
  unavailable: 'it could not be reached',
  invalid_output: 'its answer did not fit',
};

const byOf = (ctx: OperationContext): ImproveBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

async function historyOf(ctx: OperationContext, slug: Slug, callId?: string): Promise<ImproveStore> {
  if (ctx.services.improveHistory === undefined) {
    throw new OperationError('The improvement loop is not available in this process.');
  }
  return ctx.services.improveHistory(ctx.home, slug, byOf(ctx), callId);
}

/** Runs `fn`, turning a refusal of the settings or the history into an operation error. */
async function refused<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ImproveUndoError || error instanceof SettingsError) throw new OperationError(error.message);
    throw error;
  }
}

const improveInput = z.strictObject({ id: recordIdField, slug: slugField.optional() });

const improveOutput = z.strictObject({
  call_id: z.string(),
  receptionist: z.string(),
  applied: z.array(z.strictObject({ version: z.string(), ...changeShape })),
  proposed: z.array(z.strictObject({ proposal: z.string(), ...changeShape })),
  /** The one pending approval that holds every protected change of this run. */
  held: z.strictObject({ approval_id: z.string(), settings: z.array(keyField), expires_at: z.string() }).nullable(),
  dropped: z.array(
    z.strictObject({
      setting: keyField,
      why: z.enum([
        'caller_words',
        'private_words',
        'raises_visibility',
        'not_better',
        'floor',
        'adversarial',
        'no_change',
      ]),
    }),
  ),
  rounds: count,
  spent_cents: count,
  stopped: z.enum(['bar', 'rounds', 'budget', 'no_change']),
  model: z.string(),
  next: z.string(),
});

export const callsImproveOperation: Operation<typeof improveInput, typeof improveOutput> = {
  name: 'calls.improve',
  description:
    "Run the improvement loop on a scored call: a model drafts changes to the receptionist's settings, each is replayed with the call and a standing set on a copy of the settings, scored, and run against the adversarial suite; a change that raises the weakest area is kept. A kind set to auto by improve.auto.<kind> applies by itself while the area is below improve.bar; the others wait as proposals (calls.improve.accept), and persona text waits in one approval for the terminal. Spends at most improve.budget_cents. Requires read_sensitive.",
  input: improveInput,
  output: improveOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  async handler(ctx, { slug: named, id }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.improve needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const records = await ctx.services.callRecords(ctx.home, slug);
    const found = await records.getCall(id);
    if (found === undefined) {
      throw new OperationError(`There is no such call for receptionist ${slug}; run cardea calls list ${slug}.`);
    }
    const scored = await records.getScore(id);
    if (scored === undefined) {
      throw new OperationError(`This call has no score yet; score it first with cardea calls judge ${id}.`);
    }
    if (ctx.services.callImprover === undefined) {
      throw new OperationError('The improvement loop is not available in this process.');
    }
    const history = await historyOf(ctx, slug, id);
    const options = await history.options();
    const knowledge = (await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? [];
    const call = await readJudgeInput(records, found, knowledge);
    const proposalIds: string[] = [];
    let improver: CallImprover | undefined;
    try {
      improver = await ctx.services.callImprover(ctx.home, slug, { call, score: scored.result });
      const { draft, simulate, adversarial } = improver;
      const result = await improveCall(
        {
          draft,
          simulate,
          adversarial,
          history,
          proposals: {
            add: async (proposal) => {
              proposalIds.push(await history.proposals.add(proposal));
            },
          },
          approvals: { request: (req) => withApprovalsStore(ctx.home, (store) => store.request(req)) },
        },
        { lines: call.lines, score: scored.result },
        {
          receptionistSlug: slug,
          surface: ctx.via,
          modes: options.auto,
          bar: options.bar,
          budgetCents: options.budget_cents,
        },
      );
      const held = result.held;
      return {
        call_id: id,
        receptionist: slug,
        applied: result.applied.map(({ version, change }) => ({ version, ...formatChange(change) })),
        proposed: result.proposed.map((change, at) => ({ proposal: proposalIds[at] ?? '', ...formatChange(change) })),
        held:
          held === null
            ? null
            : {
                approval_id: held.id,
                settings: (JSON.parse(held.inputJson) as { changes: { key: string }[] }).changes.map((c) =>
                  keyField.parse(c.key),
                ),
                expires_at: new Date(held.expiresAt).toISOString(),
              },
        dropped: result.dropped.flatMap(({ key, why }) => (isImproveSettingKey(key) ? [{ setting: key, why }] : [])),
        rounds: result.rounds,
        spent_cents: Math.round(result.spentCents),
        stopped: result.stopped,
        model: improver.modelId,
        next:
          held !== null
            ? `cardea approvals approve ${held.id}`
            : proposalIds.length > 0
              ? `cardea calls improve-list --slug ${slug}`
              : `cardea calls score ${id}`,
      };
    } catch (error) {
      if (error instanceof CallJudgeError || error instanceof CallImproveError) {
        throw new OperationError(`${error.message} Applied changes stay; run cardea calls improve-list.`);
      }
      if (error instanceof LlmError) {
        throw new OperationError(
          `A model of the improvement loop did not answer: ${WHY[error.kind]}. Applied changes stay; run cardea calls improve-list.`,
        );
      }
      throw new OperationError(
        error instanceof SettingsError ? error.message : 'The improvement loop stopped on an error.',
      );
    } finally {
      await improver?.close();
    }
  },
};

const listInput = z.strictObject({ slug: slugField.optional() });

const listOutput = z.strictObject({
  receptionist: z.string(),
  proposals: z.array(
    z.strictObject({
      proposal: z.string(),
      call_id: z.string().nullable(),
      created_at: z.string(),
      status: z.enum(['pending', 'accepted', 'stale']),
      version: z.string().nullable(),
      ...changeShape,
    }),
  ),
  versions: z.array(
    z.strictObject({
      version: z.string(),
      call_id: z.string().nullable(),
      created_at: z.string(),
      undone_at: z.string().nullable(),
      settings: z.array(keyField),
      before: summaryText(),
      after: summaryText(),
    }),
  ),
});

const formatProposal = (p: StoredProposal) => ({
  proposal: p.id,
  call_id: p.callId,
  created_at: p.createdAt,
  status: p.status,
  version: p.version,
  ...formatChange(p.change),
});

const formatVersion = (v: StoredVersion) => ({
  version: v.id,
  call_id: v.callId,
  created_at: v.createdAt,
  undone_at: v.undoneAt,
  settings: Object.keys(v.after).filter(isImproveSettingKey),
  before: JSON.stringify(v.before),
  after: JSON.stringify(v.after),
});

export const callsImproveListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'calls.improve.list',
  description:
    'Show the proposals of the improvement loop and the changes it applied, newest last. Requires read_sensitive.',
  input: listInput,
  output: listOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug: named }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('calls.improve.list needs the read_sensitive scope.');
    const slug = await receptionistOf(ctx, named);
    const history = await historyOf(ctx, slug);
    return {
      receptionist: slug,
      proposals: (await history.proposals.list()).map(formatProposal),
      versions: (await history.versions()).map(formatVersion),
    };
  },
};

const acceptInput = z.strictObject({ proposal: proposalField, slug: slugField.optional() });

const acceptOutput = z.strictObject({
  receptionist: z.string(),
  proposal: z.string(),
  version: z.string(),
  next: z.string(),
});

const acceptText = ({ proposal, slug }: z.infer<typeof acceptInput>): string =>
  `Make a change the improvement loop proposed to ${slug ?? 'the receptionist'} (${proposal}). You can undo it.`;

export const callsImproveAcceptOperation: Operation<typeof acceptInput, typeof acceptOutput> = {
  name: 'calls.improve.accept',
  description:
    'Agree to a proposal of the improvement loop: it applies as one change, which calls.improve.undo can put back. A proposal whose setting changed since it was drafted goes stale. A proposal for text callers hear (persona text, style notes, knowledge drafts) needs a person at the terminal; over the API and MCP it only creates a pending approval.',
  input: acceptInput,
  output: acceptOutput,
  slugArg: 'slug',
  scopes: ['write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  // Text callers hear needs a person (D41): reading the proposal decides; a proposal that cannot be read asks.
  approvalRequiredWhen: async ({ slug, proposal }, check) => {
    if (slug === undefined || check?.services.improveHistory === undefined) return true;
    const history = await check.services.improveHistory(check.home, slug, { actor: 'system', via: 'cli' });
    const found = await history.proposals.get(proposal);
    return found === undefined || acceptNeedsAPerson(found.change.key);
  },
  approvalRequiredWhenLabel: 'a proposal for persona.*, improve.style_notes or improve.knowledge_drafts',
  approvalSummary: byName(acceptText),
  confirm: {
    required: () => true,
    describe: acceptText,
    preview: async (ctx, { slug: named, proposal }) => {
      const slug = await receptionistOf(ctx, named);
      const found = await (await historyOf(ctx, slug)).proposals.get(proposal);
      if (found === undefined) return '';
      return `Tested by this install's improvement loop (${found.change.area} ${Math.round(found.change.from)} to ${Math.round(found.change.to)}).\n${await changeText(ctx, slug, [found.change])}`;
    },
    scriptable: true,
  },
  async handler(ctx, { slug: named, proposal }) {
    const slug = await receptionistOf(ctx, named);
    const history = await historyOf(ctx, slug);
    const found = await history.proposals.get(proposal);
    if (found === undefined)
      throw new OperationError(`There is no proposal ${proposal}; run cardea calls improve-list.`);
    // A hard limit, whatever the gate decided before: text callers hear applies only from a person at the terminal.
    if (acceptNeedsAPerson(found.change.key) && (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt')) {
      throw new OperationError(
        `${proposal} changes what callers hear, so a person agrees to it at the terminal: run cardea calls improve-accept ${proposal}. Nothing was changed.`,
      );
    }
    const accepted = await refused(() => history.proposals.accept(proposal));
    if (!accepted.ok) throw new OperationError(accepted.reason);
    return {
      receptionist: slug,
      proposal,
      version: accepted.version.id,
      next: `cardea calls improve-undo ${accepted.version.id}`,
    };
  },
};

const undoInput = z.strictObject({ version: versionField, slug: slugField.optional() });

const undoOutput = z.strictObject({ receptionist: z.string(), version: z.string(), next: z.string() });

export const callsImproveUndoOperation: Operation<typeof undoInput, typeof undoOutput> = {
  name: 'calls.improve.undo',
  description:
    'Put back the settings a change of the improvement loop replaced. Refused once a later change touched the same settings; undo that one first.',
  input: undoInput,
  output: undoOutput,
  slugArg: 'slug',
  scopes: ['write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ version, slug }) =>
      `Put back what change ${version} of the improvement loop replaced for ${slug ?? 'the receptionist'}.`,
    scriptable: true,
  },
  async handler(ctx, { slug: named, version }) {
    const slug = await receptionistOf(ctx, named);
    const history = await historyOf(ctx, slug);
    await refused(() => history.undo(version));
    return { receptionist: slug, version, next: 'cardea calls improve-list' };
  },
};

const applyInput = z.strictObject({
  slug: slugField,
  changes: z
    .array(z.strictObject({ key: keyField, after: z.unknown() }))
    .min(1)
    .max(IMPROVE_SETTING_KEYS.length),
});

const applyOutput = z.strictObject({
  receptionist: z.string(),
  version: z.string(),
  settings: z.array(keyField),
  next: z.string(),
});

const applyText = ({ slug, changes }: z.infer<typeof applyInput>): string =>
  // Only the loop's own request (core/improve.ts) says the changes were tested here. This text is the summary of
  // any other request, an API or MCP client's included, and names only the settings, so a client cannot write "tested".
  `NOT TESTED by this install: the values came with the request, not from its improvement loop. Change what ${slug} says to callers, ${changes.length} ${changes.length === 1 ? 'setting' : 'settings'}: ${changes.map((c) => settingWords(c.key)).join(', ')}. You can undo it.`;

export const callsImproveApplyOperation: Operation<typeof applyInput, typeof applyOutput> = {
  name: 'calls.improve.apply',
  description:
    'Apply the protected changes the improvement loop tested (persona text callers hear) as one change. Over the API and MCP it only creates a pending approval; it applies when a person approves it at the terminal.',
  input: applyInput,
  output: applyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  approvalSummary: byName(applyText),
  confirm: {
    required: () => true,
    describe: applyText,
    preview: (ctx, { slug, changes }) => changeText(ctx, slug, changes),
    scriptable: false,
  },
  async handler(ctx, { slug, changes }) {
    if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt') {
      throw new OperationError(
        'These changes are what callers hear, so a person approves them at the terminal: run cardea approvals list on the machine. Nothing was changed.',
      );
    }
    const keys = changes.map((c) => c.key);
    if (new Set(keys).size !== keys.length) throw new OperationError('Each setting may appear once.');
    const history = await historyOf(ctx, slug);
    const version = await refused(() => history.apply(Object.fromEntries(changes.map((c) => [c.key, c.after]))));
    return { receptionist: slug, version: version.id, settings: keys, next: `cardea calls improve-undo ${version.id}` };
  },
};
