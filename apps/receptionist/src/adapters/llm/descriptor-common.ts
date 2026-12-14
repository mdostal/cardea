// What the four llm descriptors share (s1-llm-ai-sdk): the model choice
// steps, the key step, the offline doctor and `create`. Each provider file
// fills in its own names and help text.
import type {
  AdapterDescriptor,
  Answers,
  DoctorContext,
  DoctorFinding,
  LlmAdapter,
  Scope,
  WizardStep,
} from '@cardea/conversation';
import type { z } from 'zod';
import { createAiSdkLlm } from './ai-sdk.js';
import { type LlmProviderId, MODEL_SUGGESTIONS } from './models.js';

/** The one secret every llm adapter declares. */
export const LLM_KEY_SECRET = 'API_KEY';

/** The model choice that opens the free-text model step. */
export const OTHER_MODEL = 'other';

export interface LlmDescriptorSpec<S extends z.ZodObject> {
  providerId: LlmProviderId;
  /** The provider's name as the operator knows it. */
  providerName: string;
  title: string;
  summary: string;
  settingsSchema: S;
  /** Where the operator gets a key; printed as the key step's help. */
  keyPage?: string;
  keyRequired: boolean;
  /** Steps asked before the model choice (the compatible adapter's address). */
  leadingSteps?: readonly WizardStep[];
  /** Builds the factory options beyond provider, model and key from validated settings. */
  extraOptions?(settings: z.infer<S>): { baseUrl?: string };
}

/** The model choice and, when the operator picks "other", the free-text model name. */
export function modelSteps(providerId: LlmProviderId, providerName: string): WizardStep[] {
  const models = MODEL_SUGGESTIONS[providerId];
  return [
    {
      id: 'model',
      title: `${providerName} model`,
      help: [
        `Which ${providerName} model answers for this receptionist. The first one, ${models.default}, is the`,
        'default: fast and low cost, which suits live calls. A larger model reasons better and answers more',
        `slowly. Choose "${OTHER_MODEL}" to type any other model name; you can change it later in settings.`,
      ].join('\n'),
      fields: [
        { name: 'model', label: 'Model', kind: 'choice', required: true, choices: [...models.suggested, OTHER_MODEL] },
      ],
    },
    {
      id: 'model_other',
      title: `${providerName} model name`,
      help: `Type the model name exactly as ${providerName} lists it.`,
      fields: [{ name: 'model_other', label: 'Model name', kind: 'text', required: true }],
      when: (answers) => answers.model === OTHER_MODEL,
      check: (answers) => (nonEmpty(answers.model_other) ? undefined : 'Type a model name.'),
    },
  ];
}

/** The masked key step. */
export function keyStep(spec: { providerName: string; keyPage?: string; required: boolean }): WizardStep {
  const where = spec.keyPage
    ? `Create a key at ${spec.keyPage} and paste it here.`
    : 'Paste the key for this endpoint.';
  const optional = spec.required ? '' : ' Leave it empty when the endpoint needs no key, as most local servers do.';
  return {
    id: 'api_key',
    title: `${spec.providerName} API key`,
    help: `${where}${optional} It is stored in this receptionist's secrets, never in settings, and is not shown again.`,
    fields: [{ name: LLM_KEY_SECRET, label: 'API key', kind: 'secret', required: spec.required }],
  };
}

function nonEmpty(value: Answers[string]): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** The model name the operator chose, from the model steps' answers. */
export function modelFromAnswers(answers: Answers): string | undefined {
  const model = answers.model === OTHER_MODEL ? answers.model_other : answers.model;
  return nonEmpty(model) ? model.trim() : undefined;
}

/** Builds one llm descriptor. `doctor` reads only whether the key is set: no network (B4.8). */
export function llmDescriptor<S extends z.ZodObject>(spec: LlmDescriptorSpec<S>): AdapterDescriptor<'llm'> {
  const id = `llm.${spec.providerId}` as const;
  return Object.freeze({
    descriptorVersion: 1,
    id,
    capability: 'llm',
    title: spec.title,
    summary: spec.summary,
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: spec.settingsSchema,
    secrets: Object.freeze([
      {
        name: LLM_KEY_SECRET,
        purpose: `${spec.providerName} API key used for every model call of this receptionist`,
        required: spec.keyRequired,
      },
    ]),
    wizardSteps: Object.freeze([
      ...(spec.leadingSteps ?? []),
      ...modelSteps(spec.providerId, spec.providerName),
      keyStep({ providerName: spec.providerName, keyPage: spec.keyPage, required: spec.keyRequired }),
    ]),
    async doctor(ctx: DoctorContext): Promise<DoctorFinding[]> {
      if (await ctx.hasSecret(LLM_KEY_SECRET)) return [{ level: 'ok', message: `${id}: API key is set` }];
      if (!spec.keyRequired)
        return [{ level: 'note', message: `${id}: no API key is set; the endpoint is called without one` }];
      const where = spec.keyPage ? ` (get one at ${spec.keyPage})` : '';
      return [
        {
          level: 'fail',
          message: `${id}: no API key is set`,
          fix: `Run \`cardea settings wizard ${ctx.scopeId} llm\` and enter a ${spec.providerName} API key${where}.`,
        },
      ];
    },
    async create(scope: Scope, settings: unknown): Promise<LlmAdapter> {
      const parsed = spec.settingsSchema.parse(settings) as z.infer<S> & { model: string };
      const apiKey = await scope.secrets.get(LLM_KEY_SECRET);
      return createAiSdkLlm({
        providerId: spec.providerId,
        model: parsed.model,
        apiKey,
        ...spec.extraOptions?.(parsed),
      });
    },
  });
}
