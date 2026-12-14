// Why a model did not answer, for the operator (PANT-2524). The conversation goes on without the answer (it
// apologises, then takes a message), which to a listener sounds like a bad line; a wrong key and an unknown
// model sound the same. The adapter has already put the cause in fixed words that hold no key, no request
// and no answer, so those are what is passed on here.
import { type LlmAdapter, LlmError } from '@cardea/conversation';

/** The adapter, telling `failed` of each call that got no answer; a call its caller gave up is not one. */
export function reportingModel(model: LlmAdapter, failed: (error: LlmError) => void): LlmAdapter {
  return Object.freeze({
    ...model,
    async generate(request) {
      try {
        return await model.generate(request);
      } catch (error) {
        if (!request.signal.aborted) {
          failed(error instanceof LlmError ? error : new LlmError('unavailable', false, 'the model adapter failed'));
        }
        throw error;
      }
    },
  } satisfies LlmAdapter);
}

/** The line a person at a terminal reads, and what to do about it. */
export function modelFailureLine(slug: string, error: LlmError): string {
  const change = `To change the model or its key: cardea settings wizard ${slug} llm`;
  return `(for you: the model did not answer. ${error.message}. ${change})`;
}
