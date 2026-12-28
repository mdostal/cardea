// The review's monthly cost line (PANT-3164, persona finding f14): what the chosen pieces typically cost a
// month at a stated number of calls, added up from the number, the call minutes, the speech and the model.
// The figures are the dated ones in `adapters/prices.ts` and the model study's cost of a call; nothing is
// fetched. Every amount is billed by the provider named, never by Cardea (D8).
import type { Answers } from '@cardea/conversation';
import { modelsOf, pickFor, STUDY_SNAPSHOT, type StudyProvider } from '../adapters/llm/model-study/index.js';
import { DEFAULT_PROFILE } from '../adapters/llm/model-study/profiles.js';
import {
  CARRIER_PRICES,
  DEEPGRAM_PRICE,
  GEMINI_LIVE_PRICE,
  PRICES_AS_OF,
  usd,
  XAI_LIVE_PRICE,
} from '../adapters/prices.js';
import type { PlanStep } from './plan.js';
import { reachesByPhone } from './steps/reach.js';

/** The volume the line is worked out for: a single operator's month (docs/research/voice-runtime-comparison.md §4.3). */
export const COST_CALLS = 100;
export const COST_CALL_MINUTES = 3;

export const COST_LINE_START = 'What this will cost you each month:';

const PROVIDER_NAMES: Readonly<Record<StudyProvider, string>> = Object.freeze({
  google: 'Google',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
});

/** The adapter under an answer key (`adapters.llm`): the answer, else the row "How it is built" lists for it. */
function adapterFor(key: string, steps: readonly PlanStep[], answers: Answers): string | undefined {
  const answered = answers[key];
  if (typeof answered === 'string') return answered === 'none' ? undefined : answered;
  const row = steps.flatMap((step) => step.stack ?? []).find((candidate) => `adapters.${candidate.capability}` === key);
  return row?.state === 'skipped' ? undefined : (row?.adapter ?? undefined);
}

/** The model's cost of one call, who bills it, or `null` when it is not known. */
function modelCost(adapter: string, answers: Answers): { perCall: number; by?: string } | null {
  const provider = adapter.split('.')[1];
  // A model on the operator's own server costs nothing a call (adapters/stack.ts ADAPTER_NOTES).
  if (provider === 'openai-compatible') return { perCall: 0 };
  if (provider !== 'google' && provider !== 'openai' && provider !== 'anthropic') return null;
  const chosen = answers[`${adapter}.model`];
  const id = typeof chosen === 'string' ? chosen : pickFor(STUDY_SNAPSHOT, provider, DEFAULT_PROFILE)?.id;
  const cost = modelsOf(STUDY_SNAPSHOT, provider).find((model) => model.id === id)?.costCall;
  return cost === undefined || cost === null ? null : { perCall: cost, by: PROVIDER_NAMES[provider] };
}

/**
 * What a model online typically costs for the month's conversations, as the model choice shows it on each option
 * (PANT-3459): "Cost: about $4.50 for 100 conversations, at typical prices as of …". `undefined` for a model whose
 * cost is not known and for one that costs nothing a call.
 */
export function modelCostNote(adapter: string, answers: Answers): string | undefined {
  const model = modelCost(adapter, answers);
  if (model === null || model.perCall <= 0) return undefined;
  return `Cost: about ${usd(COST_CALLS * model.perCall)} for ${COST_CALLS} conversations, at typical prices as of ${PRICES_AS_OF}.`;
}

/** "A", "A and B", "A, B and C". */
function listed(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The review's one cost line, or `undefined` outside a full setup (a settings run reconfigures one piece and
 * has not the answers to add up). Parts whose cost is not known are named and left out of the sum.
 */
export function monthlyCostLine(steps: readonly PlanStep[], answers: Answers): string | undefined {
  if (!steps.some((step) => step.stack !== undefined)) return undefined;
  const parts: { name: string; amount: number }[] = [];
  const billers: string[] = [];
  const unknown: string[] = [];
  const billedBy = (name: string | undefined) => {
    if (name !== undefined && !billers.includes(name)) billers.push(name);
  };
  const minutes = COST_CALLS * COST_CALL_MINUTES;
  const byPhone = answers['phone.skip'] !== true && reachesByPhone(answers);
  // The carrier chosen; answer files from before reach.carrier name only the numbers adapter (D71).
  const numbers = answers['adapters.numbers'];
  const carrier =
    typeof answers['reach.carrier'] === 'string'
      ? answers['reach.carrier']
      : typeof numbers === 'string'
        ? numbers.split('.')[1]
        : undefined;
  const price = byPhone && carrier !== undefined ? CARRIER_PRICES[carrier] : undefined;
  if (byPhone && price === undefined) unknown.push('the phone company');
  if (price !== undefined) {
    const choice = answers[`numbers.${carrier}.number_choice`];
    if (choice !== undefined && choice !== 'skip') parts.push({ name: 'number', amount: price.numberMonthly });
    parts.push({ name: 'minutes', amount: minutes * price.callMinute });
    billedBy(price.name);
    const runtime = adapterFor('adapters.voice_runtime', steps, answers);
    const live =
      runtime === 'voice_runtime.gemini_live'
        ? GEMINI_LIVE_PRICE
        : runtime === 'voice_runtime.xai_live'
          ? XAI_LIVE_PRICE
          : undefined;
    if (live !== undefined) {
      parts.push({ name: 'speech', amount: minutes * live.minute });
      billedBy(live.name);
    } else if (
      (runtime !== undefined && runtime !== 'voice_runtime.carrier_speech') ||
      (!price.speechIncluded && answers['adapters.stt'] === 'stt.google')
    ) {
      unknown.push('the speech');
    } else if (!price.speechIncluded) {
      parts.push({ name: 'speech', amount: minutes * (DEEPGRAM_PRICE.listenMinute + DEEPGRAM_PRICE.speakMinute) });
      billedBy(DEEPGRAM_PRICE.name);
    }
  }
  const llm = adapterFor('adapters.llm', steps, answers);
  if (llm !== undefined) {
    const model = modelCost(llm, answers);
    if (model === null) unknown.push('the model');
    else if (model.perCall > 0) {
      parts.push({ name: 'model', amount: COST_CALLS * model.perCall });
      billedBy(model.by);
    }
  }
  const notCounted = unknown.length === 0 ? '' : ` The cost of ${listed(unknown)} is not known and not counted.`;
  if (parts.length === 0) {
    return unknown.length === 0
      ? `${COST_LINE_START} nothing. No paid service is connected.`
      : `${COST_LINE_START} not known.${notCounted}`;
  }
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  const what = byPhone ? `${COST_CALLS} calls of ${COST_CALL_MINUTES} minutes` : `${COST_CALLS} conversations`;
  return [
    `${COST_LINE_START} about ${usd(total)} for ${what}`,
    `(${parts.map((part) => `${part.name} ${usd(part.amount)}`).join(', ')}), at typical prices as of ${PRICES_AS_OF}.`,
    ...(byPhone ? [] : ['No phone number, so nothing for a number or call minutes.']),
    `Billed by ${listed(billers)}, not Cardea; twice the calls cost about twice as much.${notCounted}`,
  ].join(' ');
}
