// What the Customize page chooses from (PANT-3532), on the CLI, the operator API and MCP alike (D27):
//
//   voices.providers    every speech adapter of this build: whether its key is there or what it needs, its models,
//                       whether it lists voices (character.voices) and what speaking costs
//   assistants.starters the starter personas: a manner to begin from, words only
//
// Both only read. Hearing a voice is `character.sample`; keeping a choice is `assistants.set`.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { speechCostOf, voicesOf } from '../../adapters/tts/voices.js';
import { readStarters } from '../../assistants/starters.js';
import { untrusted } from '../../control/untrusted.js';
import { modelKeyAdapterOf } from '../../core/voice-sample.js';
import type { Slug } from '../../store/slug.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

const providersInput = z.strictObject({ slug: slugField });
const providersOutput = z.strictObject({
  receptionist: z.string(),
  providers: z.array(
    z.strictObject({
      /** The adapter id: what `voice_provider` and `provider` take. */
      id: z.string(),
      title: z.string(),
      summary: z.string(),
      /** True when its key is there, or it needs none. */
      ready: z.boolean(),
      /** What it still needs, in the adapter's own words; empty when ready. */
      needs: z.array(z.string()),
      /** True when `character.voices` lists its voices; a voice can always be named by its id. */
      lists_voices: z.boolean(),
      /** The speech models its setup offers, the default first. */
      models: z.array(z.string()),
      /** Whether it takes a speaking style in words (`voice_instructions`). */
      takes_style: z.boolean(),
      /** About what a minute of speech costs in US dollars on the operator's own account; 0 is free, null unknown. */
      usd_per_minute: z.number().nullable(),
    }),
  ),
});

function modelsOf(adapter: AdapterDescriptor<string>): string[] {
  const field = (adapter.wizardSteps ?? []).flatMap((step) => step.fields).find((one) => one.name === 'model');
  return [...(field?.choices ?? [])];
}

/** Whether the adapter's settings know a speaking style; its other fields do not matter here. */
function takesStyle(adapter: AdapterDescriptor<string>): boolean {
  const parsed = adapter.settingsSchema.safeParse({ instructions: 'Warm.' });
  return parsed.success
    ? (parsed.data as { instructions?: unknown }).instructions !== undefined
    : !parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys' && issue.keys.includes('instructions'));
}

/** Whether a required key of `adapter` is there: its own, or the one of the model of the same provider. */
async function missingOf(ctx: OperationContext, slug: Slug, adapter: AdapterDescriptor<string>): Promise<string[]> {
  const wizard = ctx.services.wizard;
  if (wizard === undefined) return [];
  const model = modelKeyAdapterOf(adapter.id);
  const missing: string[] = [];
  for (const secret of adapter.secrets) {
    if (!secret.required) continue;
    const held = (adapterId: string) => wizard.secretPresent(ctx.home, { slug, adapterId, name: secret.name });
    if (await held(adapter.id)) continue;
    if (model !== undefined && (await held(model))) continue;
    missing.push(secret.purpose);
  }
  return missing;
}

export const voicesProvidersOperation: Operation<typeof providersInput, typeof providersOutput> = {
  name: 'voices.providers',
  description:
    'List the speech providers an assistant can speak with: every speech adapter of this build, whether its key is there or what it still needs, the models it offers, whether it lists its voices, and about what a minute of speech costs.',
  input: providersInput,
  output: providersOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const adapters = ctx.services.wizard?.registry.byCapability('tts') ?? [];
    return {
      receptionist: slug,
      providers: await Promise.all(
        adapters.map(async (adapter) => {
          const needs = await missingOf(ctx, slug, adapter);
          return {
            id: adapter.id,
            title: adapter.title,
            summary: adapter.summary,
            ready: needs.length === 0,
            needs,
            lists_voices: (voicesOf(adapter)?.length ?? 0) > 0,
            models: modelsOf(adapter),
            takes_style: takesStyle(adapter),
            usd_per_minute: speechCostOf(adapter) ?? null,
          };
        }),
      ),
    };
  },
};

const operatorText = untrusted(z.string(), { source: 'operator' });
const startersInput = z.strictObject({});
const startersOutput = z.strictObject({
  starters: z.array(
    z.strictObject({
      id: z.string(),
      title: operatorText,
      /** A name to suggest. */
      name: operatorText,
      suits: operatorText,
      tone: operatorText,
      bio: operatorText,
      /** Something it would say on the phone, to hear with character.sample. */
      line: operatorText,
      speaking_style: operatorText.nullable(),
      /** Words a provider may use of a voice that fits. */
      voice_words: z.array(z.string()),
    }),
  ),
  /** Files in the folder that are no starter, and why. */
  skipped: untrusted(z.array(z.string()), { source: 'operator' }),
});

export const assistantsStartersOperation: Operation<typeof startersInput, typeof startersOutput> = {
  name: 'assistants.starters',
  description:
    "List the starter personas: for each a name to suggest, a tone and bio, a line to hear, how the voice speaks and what it suits. They are words to start an assistant from with assistants.set; nothing in them changes what a role may do. An operator's own are read from the personas folder of the instance home.",
  input: startersInput,
  output: startersOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const { starters, skipped } = readStarters(ctx.home);
    return {
      starters: starters.map((starter) => ({ ...starter, speaking_style: starter.speaking_style ?? null })),
      skipped: skipped.map(({ file, reason }) => `${file}: ${reason}`),
    };
  },
};

export const CUSTOMIZE_OPERATIONS = [voicesProvidersOperation, assistantsStartersOperation] as const;
