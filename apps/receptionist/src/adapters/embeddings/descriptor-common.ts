// Shared descriptor builder for the three embeddings adapters (m6-embeddings):
// `embeddings.google`, `embeddings.openai` and `embeddings.openai-compatible`.
// Each adapter can reuse the API key of the matching `llm.<provider>` adapter.
import type {
  AdapterDescriptor,
  AdapterGuide,
  Answers,
  DoctorContext,
  DoctorFinding,
  Scope,
  WizardStep,
} from '@cardea/conversation';
import type { z } from 'zod';
import type { EmbeddingsAdapter } from '../../contracts/embeddings.js';
import { LLM_KEY_SECRET, OTHER_MODEL } from '../llm/descriptor-common.js';
import { createAiSdkEmbeddings } from './ai-sdk.js';
import { EMBEDDINGS_MODEL_SUGGESTIONS, type EmbeddingsProviderId } from './models.js';

/** Wizard field that copies the matching model adapter's API key instead of asking for one. */
export const EMBEDDINGS_REUSE_FIELD = 'reuse_model_account';

export interface EmbeddingsDescriptorSpec<S extends z.ZodObject> {
  providerId: EmbeddingsProviderId;
  providerName: string;
  title: string;
  summary: string;
  /** Explains what is sent where when this embeddings adapter is used. */
  dataDestination: string;
  settingsSchema: S;
  keyPage?: string;
  keyRequired: boolean;
  /** Where to get the key, step by step, and the live check of it (PANT-3360). */
  guide?: AdapterGuide;
  leadingSteps?: readonly WizardStep[];
  extraOptions?(settings: z.infer<S>): { baseUrl?: string };
}

function nonEmpty(value: Answers[string]): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function embeddingsModelFromAnswers(answers: Answers): string | undefined {
  const model = answers.model === OTHER_MODEL ? answers.model_other : answers.model;
  return nonEmpty(model) ? model.trim() : undefined;
}

function modelSteps(providerId: EmbeddingsProviderId, providerName: string, dataDestination: string): WizardStep[] {
  const models = EMBEDDINGS_MODEL_SUGGESTIONS[providerId];
  return [
    {
      id: 'model',
      title: `${providerName} embeddings model`,
      help: [
        `Which ${providerName} model turns call passages and questions into vectors for search by meaning.`,
        `${dataDestination}`,
        `The first one, ${models.default}, is the default. Choose "${OTHER_MODEL}" to type any other model name.`,
      ].join('\n'),
      fields: [
        { name: 'model', label: 'Model', kind: 'choice', required: true, choices: [...models.suggested, OTHER_MODEL] },
      ],
    },
    {
      id: 'model_other',
      title: `${providerName} embeddings model name`,
      help: `Type the embedding model name exactly as ${providerName} lists it.`,
      fields: [{ name: 'model_other', label: 'Model name', kind: 'text', required: true }],
      when: (answers) => answers.model === OTHER_MODEL,
      check: (answers) => (nonEmpty(answers.model_other) ? undefined : 'Type a model name.'),
    },
  ];
}

function keySteps(spec: { providerName: string; keyPage?: string; required: boolean }): WizardStep[] {
  const where = spec.keyPage
    ? `Create a key at ${spec.keyPage} and paste it here.`
    : 'Paste the key for this endpoint.';
  const optional = spec.required ? '' : ' Leave it empty when the endpoint needs no key, as most local servers do.';
  return [
    {
      id: 'reuse',
      title: `${spec.providerName} API key for embeddings`,
      help: `If this receptionist already uses a ${spec.providerName} model, answer yes to reuse that key. Otherwise you paste one next.`,
      fields: [
        {
          name: EMBEDDINGS_REUSE_FIELD,
          label: `Reuse the ${spec.providerName} model key`,
          kind: 'boolean',
          required: true,
        },
      ],
    },
    {
      id: 'api_key',
      title: `${spec.providerName} API key`,
      help: `${where}${optional} It is stored in this receptionist's secrets, never in settings, and is not shown again.`,
      fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: spec.required }],
      when: (answers) => answers[EMBEDDINGS_REUSE_FIELD] === false,
    },
  ];
}

export function embeddingsDescriptor<S extends z.ZodObject>(
  spec: EmbeddingsDescriptorSpec<S>,
): AdapterDescriptor<'embeddings'> {
  const id = `embeddings.${spec.providerId}` as const;
  return Object.freeze({
    descriptorVersion: 1,
    id,
    capability: 'embeddings',
    title: spec.title,
    summary: spec.summary,
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: spec.settingsSchema,
    ...(spec.guide === undefined ? {} : { guide: spec.guide }),
    secrets: Object.freeze([
      {
        name: LLM_KEY_SECRET,
        purpose: `${spec.providerName} API key used for embedding call passages and recall queries`,
        required: spec.keyRequired,
      },
    ]),
    wizardSteps: Object.freeze([
      ...(spec.leadingSteps ?? []),
      ...modelSteps(spec.providerId, spec.providerName, spec.dataDestination),
      ...keySteps({ providerName: spec.providerName, keyPage: spec.keyPage, required: spec.keyRequired }),
    ]),
    async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
      if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${id}: API key is set` }];
      if (!spec.keyRequired) {
        return [{ level: 'note', message: `${id}: no API key is set; the endpoint is called without one` }];
      }
      const where = spec.keyPage ? ` (get one at ${spec.keyPage})` : '';
      return [
        {
          level: 'fail',
          message: `${id}: no API key is set`,
          fix: `Run \`cardea settings wizard ${ctx.scopeId} embeddings\` and enter a ${spec.providerName} API key${where}.`,
        },
      ];
    },
    async create(scope: Scope, settings: unknown): Promise<EmbeddingsAdapter> {
      const parsed = spec.settingsSchema.parse(settings) as z.infer<S> & { model: string };
      const apiKey = await scope.secrets.get(LLM_KEY_SECRET);
      return createAiSdkEmbeddings({
        providerId: spec.providerId,
        model: parsed.model,
        apiKey,
        ...spec.extraOptions?.(parsed),
      });
    },
  });
}
