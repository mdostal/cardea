// An adapter's guide as setup shows it (PANT-3360): what it costs, numbered steps with the exact page
// for each, which value goes in which box, and a live check of the typed keys with the step to redo.
// The guide is data on the adapter's descriptor; this file only renders and runs it.
import type { AdapterDescriptor, AdapterGuide, GuideCheckResult, GuideFetch, GuideStep } from '@cardea/conversation';

/** The adapter's wizard step that shows its guide: the one it names, else the first that asks for a key. */
export function guideStepId(adapter: AdapterDescriptor<string>): string | undefined {
  const guide = adapter.guide;
  if (guide === undefined) return undefined;
  if (guide.step !== undefined) return guide.step;
  const keyed = adapter.wizardSteps.find((step) => step.fields.some((field) => field.kind === 'secret'));
  return (keyed ?? adapter.wizardSteps[0])?.id;
}

/**
 * One step as a numbered line, with its page after a colon so a terminal and the browser both show it whole. A
 * referral link carries its disclosure right after it (PANT-3528).
 */
export function guideStepLine(step: GuideStep, number: number): string {
  if (step.url === undefined) return `${number}. ${step.text}`;
  const line = `${number}. ${step.text}: ${step.url}`;
  return step.disclosure === undefined ? line : `${line} (${step.disclosure})`;
}

/** The guide as lines: the cost first, then the steps, then which value goes in which box. */
export function guideLines(adapter: Pick<AdapterDescriptor<string>, 'guide' | 'wizardSteps'>): string[] {
  const guide = adapter.guide;
  if (guide === undefined) return [];
  const labels = new Map(adapter.wizardSteps.flatMap((step) => step.fields.map((field) => [field.name, field.label])));
  return [
    `What ${guide.provider} costs: ${guide.cost}`,
    ...guide.steps.map((step, at) => guideStepLine(step, at + 1)),
    ...(guide.values.length === 0 ? [] : ['Which value goes in which box:']),
    ...guide.values.map((value) => `- ${labels.get(value.field) ?? value.field}: ${value.where} ${value.looksLike}`),
  ];
}

/** The step's own help with the adapter's guide after it. */
export function withGuide(help: string | undefined, adapter: AdapterDescriptor<string>): string | undefined {
  const lines = guideLines(adapter);
  if (lines.length === 0) return help;
  return [help, ...lines].filter((line) => line !== undefined && line !== '').join('\n');
}

/** How long a live check waits for the provider before it says so. */
const CHECK_TIMEOUT_MS = 10_000;

/**
 * Runs the guide's live check on the typed values. A check that cannot reach the provider, or throws,
 * comes back as a plain reason, never as an error: the person decides whether to keep the values.
 */
export async function checkGuide(
  guide: AdapterGuide,
  values: Readonly<Record<string, string>>,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<GuideCheckResult | undefined> {
  if (guide.check === undefined) return undefined;
  if ((guide.checkFields ?? []).some((field) => !values[field])) return undefined;
  const timed: GuideFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  try {
    return await guide.check(values, timed);
  } catch (error) {
    const why = error instanceof Error && error.name === 'TimeoutError' ? 'it did not answer in time' : 'no connection';
    return { ok: false, reason: `Cardea could not reach ${guide.provider} to check the key (${why}).`, redo: 0 };
  }
}

/** The lines setup shows for a failed check: the reason, then the step to do again with its page. */
export function checkFailureLines(guide: AdapterGuide, result: { reason: string; redo: number }): string[] {
  const step = guide.steps[result.redo - 1];
  return step === undefined ? [result.reason] : [result.reason, `Do this again: ${guideStepLine(step, result.redo)}`];
}
