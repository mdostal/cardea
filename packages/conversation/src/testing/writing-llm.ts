// A model for tests that writes its answer bit by bit (PANT-4120).
import type { LlmAdapter, LlmRequest, LlmResponse } from '../index.js';

/**
 * `inner`, writing its answer piece by piece in the order of the schema it was asked with, the way a model that streams
 * does (PANT-4120). `afterSay` runs once `say` is whole, before anything that follows it.
 */
export function writingLlm(
  inner: LlmAdapter,
  hooks: { afterSay?: (req: LlmRequest<unknown>) => void | Promise<void> } = {},
): LlmAdapter {
  return {
    ...inner,
    streams: true,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      const answer = await inner.generate(req);
      const value = answer.value as Record<string, unknown>;
      const order = Object.keys((req.schema as { shape?: object }).shape ?? value);
      const keys = [
        ...order.filter((key) => key in value),
        ...Object.keys(value).filter((key) => !order.includes(key)),
      ];
      const soFar: Record<string, unknown> = {};
      const tell = async () => {
        await Promise.resolve();
        if (!req.signal.aborted) req.onPartial?.({ ...soFar });
      };
      for (const key of keys) {
        const whole = value[key];
        if (key === 'say' && typeof whole === 'string')
          for (let end = 5; end < whole.length; end += 5) {
            soFar.say = whole.slice(0, end);
            await tell();
          }
        soFar[key] = whole;
        await tell();
        if (key === 'say') await hooks.afterSay?.(req as LlmRequest<unknown>);
      }
      return answer;
    },
  };
}
