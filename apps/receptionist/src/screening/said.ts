import type { LlmRequest } from '@cardea/conversation';

/** What the other party said so far, this turn included: untrusted text, only searched for figures and addresses. */
export const saidIn = (request: LlmRequest<unknown>): string =>
  [
    ...request.history.filter((line) => line.role === 'party').map((line) => line.text),
    ...(request.input.context ?? []).map((part) => (part.origin === 'party' && part.type === 'text' ? part.text : '')),
  ].join(' ');
