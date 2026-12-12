// The `translation.llm` descriptor (ui-translation, D48): optional and off by default. No secret
// of its own and nothing for the operator to arrange: it uses the model the receptionist already
// has. One wizard step, "Languages".
//
// A `Scope` reaches no other capability, so `create` returns a binding: the composition root hands
// it the receptionist's resolved `LlmAdapter` and gets a translator per conversation.
import type { AdapterDescriptor, LlmAdapter, WizardStep } from '@cardea/conversation';
import { z } from 'zod';
import { LANGUAGE_CODE, type Translator } from '../../../contracts/index.js';
import { createLlmTranslator, TRANSLATION_LLM_ID, type TranslationLimits } from './adapter.js';

const language = z.string().regex(LANGUAGE_CODE);

/**
 * `operatorLanguage`: what the operator reads the transcript in. `translateTranscript`: translate
 * each line for the operator. `translateReplies`: speak replies in the caller's language.
 * `callerLanguage`: the caller's language, or `auto` to take the one the model detects.
 */
export const TranslationSettingsSchema = z.strictObject({
  operatorLanguage: language.default('en'),
  translateTranscript: z.boolean().default(false),
  translateReplies: z.boolean().default(false),
  callerLanguage: z.union([z.literal('auto'), language]).default('auto'),
});
export type TranslationSettings = z.infer<typeof TranslationSettingsSchema>;

export const TRANSLATION_WIZARD_STEP: WizardStep = {
  id: 'languages',
  title: 'Languages',
  help: 'Optional, and off unless you turn it on. Translation uses the model you already chose, so there is nothing else to set up. Each translated line is one more model call.',
  fields: [
    {
      name: 'operatorLanguage',
      label: 'The language you read calls in (for example en)',
      kind: 'text',
      required: false,
    },
    {
      name: 'translateTranscript',
      label: 'Show each line of a call translated into your language',
      kind: 'boolean',
      required: false,
    },
    {
      name: 'translateReplies',
      label: 'Answer callers in their own language when the voice can speak it',
      kind: 'boolean',
      required: false,
    },
    {
      name: 'callerLanguage',
      label: 'The caller’s language: auto, or a code such as de',
      kind: 'text',
      required: false,
    },
  ],
  check(answers) {
    for (const name of ['operatorLanguage', 'callerLanguage'] as const) {
      const value = answers[name];
      if (value === undefined || value === '' || (name === 'callerLanguage' && value === 'auto')) continue;
      if (typeof value !== 'string' || !LANGUAGE_CODE.test(value))
        return `${name}: use a language code such as en or de`;
    }
    return undefined;
  },
};

/** What `create` returns: the parsed settings and a binder to the receptionist's model. */
export interface TranslationBinding {
  readonly settings: TranslationSettings;
  /** A translator over `llm`; make one per conversation, since the call budget is the translator's. */
  translator(llm: LlmAdapter, limits?: Partial<TranslationLimits>): Translator;
}

export const translationLlmDescriptor: AdapterDescriptor<'translation'> = {
  descriptorVersion: 1,
  id: TRANSLATION_LLM_ID,
  capability: 'translation',
  title: 'Translation with your model',
  summary:
    'Optional and off by default: translates call lines for you, and replies for the caller, with the model you already use.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: TranslationSettingsSchema,
  secrets: [],
  wizardSteps: [TRANSLATION_WIZARD_STEP],
  async doctor() {
    return [{ level: 'ok', message: 'Translation needs no key of its own; it uses the receptionist’s model.' }];
  },
  async create(_scope, settings): Promise<TranslationBinding> {
    const parsed = TranslationSettingsSchema.parse(settings ?? {});
    return Object.freeze({
      settings: parsed,
      translator: (llm: LlmAdapter, limits?: Partial<TranslationLimits>) => createLlmTranslator({ llm, limits }),
    });
  },
};
