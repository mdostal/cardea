// Fixtures for the browser wizard and the settings screen. `fakePlan` stands in for `wizard.next`:
// a small plan with one step of each field kind, a `check` on the number, a step with a `when`
// filter on a yes/no answer and a step with a protected value. The real plan and its rules are tested
// on the server (wizard-next.test.ts); here only what the browser draws from the answer matters.
// Placeholder values only: no real name, number, domain or secret.

import { createOperationsClient, type OperationsClient } from '../../src/api/client';
import type { WizardAnswers, WizardNext, WizardStepView } from '../../src/api/operations';
import { createMemorySession } from '../../src/api/session';

export const BASICS: WizardStepView = {
  id: 'basics',
  title: 'The receptionist',
  help: 'Name it and say how it behaves.',
  fields: [
    { name: 'slug', label: 'Short name', kind: 'text', required: true, help: 'Lowercase letters and dashes.' },
    { name: 'tone', label: 'Tone', kind: 'choice', required: true, choices: ['plain', 'warm'], default: 'plain' },
    { name: 'extras', label: 'Ask the extra questions?', kind: 'boolean', required: true, default: false },
    { name: 'minutes', label: 'Longest call in minutes', kind: 'number', required: true, suggested: '10' },
    { name: 'region', label: 'Region', kind: 'text', required: true, silent: true, default: 'any' },
  ],
};

/** Shown only when `extras` is yes: the `when` filter of the plan. */
export const EXTRAS: WizardStepView = {
  id: 'extras',
  title: 'Extra questions',
  fields: [{ name: 'motto', label: 'Motto', kind: 'text', required: false }],
};

export const CONNECT: WizardStepView = {
  id: 'connect',
  title: 'Connect the service',
  fields: [
    { name: 'account', label: 'Account name', kind: 'text', required: true, default: 'acct-example' },
    { name: 'access', label: 'Access value', kind: 'secret', required: true },
  ],
};

export const COMMAND = 'cardea wizard set-value access';
export const MINUTES_CHECK = 'Longest call in minutes: give a number from 1 to 60';

const filled = (answers: WizardAnswers, name: string) => answers[name] !== undefined && answers[name] !== '';

/** `wizard.next` over the fixture plan. `held()` says whether the protected value is set at the terminal. */
export function fakePlan(held: () => boolean = () => false) {
  return (input: { answers: WizardAnswers }): WizardNext => {
    const { answers } = input;
    const steps = [BASICS, ...(answers.extras === true ? [EXTRAS] : []), CONNECT];
    const problems: WizardNext['problems'] = [];
    let next: WizardStepView | null = null;
    if (!filled(answers, 'slug') || !filled(answers, 'minutes')) {
      next = BASICS;
      if (answers.slug === '') problems.push({ field: 'slug', message: 'Short name: has no answer' });
    } else {
      const minutes = Number(answers.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
        next = BASICS;
        problems.push({ field: 'minutes', message: MINUTES_CHECK });
      } else if (answers.extras === true && answers.motto === undefined) next = EXTRAS;
      else if (answers.account === undefined || !held()) next = CONNECT;
    }
    const at = next ? steps.indexOf(next) : steps.length;
    return {
      next,
      steps: [...steps.map(({ id, title }) => ({ id, title })), { id: 'review', title: 'Review' }],
      unavailable: [],
      progress: { index: at, total: steps.length + 1 },
      problems,
      protected_values: [{ field: 'access', present: held(), after_apply: false, command: COMMAND }],
      review: next
        ? []
        : [`Your receptionist`, `Create receptionist ${String(answers.slug)}`, `Tone: ${String(answers.tone)}`],
      review_sections: next
        ? []
        : [
            {
              title: 'Your receptionist',
              lines: [`Create receptionist ${String(answers.slug)}`, `Tone: ${String(answers.tone)}`],
            },
          ],
    };
  };
}

export interface SeenRequest {
  name: string;
  body: Record<string, unknown>;
}

export type Reply = { status: number; body: unknown };

/**
 * The real operations client over a fake server, so `confirm_required` and 202 go through the same
 * code as in the browser. Each handler answers one request to its operation.
 */
export function clientOver(handlers: Record<string, (body: Record<string, unknown>) => Reply>): {
  client: OperationsClient;
  seen: SeenRequest[];
} {
  const seen: SeenRequest[] = [];
  const fetch = (async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const name = decodeURIComponent(String(url).split('/').at(-1) ?? '');
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    seen.push({ name, body });
    const handler = handlers[name];
    const reply = handler
      ? handler(body)
      : { status: 400, body: { error: { code: 'invalid_input', message: `no fake for ${name}` } } };
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { client: createOperationsClient({ session: createMemorySession('test-token'), fetch }), seen };
}

export const ok = (data: unknown): Reply => ({ status: 200, body: { data, untrusted: {} } });
export const needsConfirm = (text: string): Reply => ({
  status: 409,
  body: { error: { code: 'confirm_required', message: text, confirm: text } },
});
export const pending = (id: string): Reply => ({
  status: 202,
  body: {
    data: { pending_approval: { id, summary: 'a change', expires_at: '2026-12-31T00:00:00.000Z' } },
    untrusted: {},
  },
});
