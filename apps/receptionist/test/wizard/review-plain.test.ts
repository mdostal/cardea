// PANT-2742 (persona findings f10, f29): the review page is in plain words. It names no field by its key,
// and every key not set says what it is for, that setup finishes without it, and how to give it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { buildWizardPlan, type PlanField } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Field {
  name: string;
  label: string;
  kind: string;
  required: boolean;
  choices?: string[];
  default?: string | boolean;
  suggested?: string | boolean;
}
interface NextReply {
  next: { id: string; fields: Field[] } | null;
  review: string[];
  problems: unknown[];
  protected_values: { field: string; present: boolean; command: string }[];
}

/** Every choice taken, with a phone, a model and a calendar: the review with the most keys still to give. */
const CHOSEN: Record<string, string | boolean> = {
  brand: 'Example Studio',
  slug: 'studio',
  type: 'full',
  'phone.skip': false,
  'where.skip': false,
  'integrations.skip': false,
  'reach.phone': true,
  'adapters.llm': 'llm.google',
  'adapters.calendar': 'calendar.caldav',
  'calendar.caldav.server': 'https://dav.example.com',
  'meetings.invite_address': 'desk@example.com',
};

const registry = createAdapterMechanism({ env: {} }).registry;

/** A key's label, from its adapter's own wizard steps: `numbers.plivo.AUTH_ID` is Plivo's `AUTH_ID`. */
function keyLabel(key: string): string {
  const adapterId = key.split('.').slice(0, 2).join('.');
  const name = key.slice(adapterId.length + 1);
  const field = registry
    .get(adapterId)
    ?.wizardSteps.flatMap((step) => step.fields)
    .find((f) => f.name === name);
  return field?.label ?? key;
}

/** The review the browser shows once every step is answered the way Enter answers it, and every field of its plan. */
async function browserReview(): Promise<{ reply: NextReply; fields: readonly PlanField[] }> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-review-plain-')) as HomePath;
  scratch.push(home);
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = { ...CHOSEN };
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
    if (reply.next === null) {
      return {
        reply,
        fields: buildWizardPlan(registry, presetOf(answers), answers).steps.flatMap((step) => step.fields),
      };
    }
    let answered = false;
    for (const field of reply.next.fields) {
      // A key is typed at a terminal; the browser sends nothing for it.
      if (field.kind === 'secret' || answers[field.name] !== undefined) continue;
      answers[field.name] =
        field.default ??
        field.suggested ??
        (field.kind === 'boolean' ? false : field.kind === 'choice' ? (field.choices?.[0] ?? '') : '');
      answered = true;
    }
    if (!answered) throw new Error(`stuck at ${reply.next.id}: ${JSON.stringify(reply.problems)}`);
  }
  throw new Error('the wizard did not finish');
}

it('the review names no field by its key, and every key not set has its purpose and next step', async () => {
  const { reply, fields } = await browserReview();
  const review = reply.review;

  // No raw key names: a dotted field name (numbers.plivo.AUTH_ID, adapters.llm) appears on no line.
  const names = [...fields.map((field) => field.name), ...reply.protected_values.map((value) => value.field)];
  for (const name of names.filter((n) => n.includes('.'))) {
    expect(review.filter((line) => line.includes(name))).toEqual([]);
  }
  expect(review.join('\n')).not.toContain('not set');

  // Every key not set: its label, what it is for, that setup finishes without it, and the command.
  // A calendar is chosen from the server's list once the account is given, so it is not a key to type.
  const silent = new Set(fields.filter((field) => field.silent === true).map((field) => field.name));
  const missing = reply.protected_values.filter((value) => !value.present && !silent.has(value.field));
  expect(missing.length).toBeGreaterThan(1);
  for (const value of missing) {
    const label = keyLabel(value.field);
    const line = review.find((l) => l.startsWith(`${label.replace(/[?:]\s*$/, '')} (`) && l.endsWith(value.command));
    expect(line, value.field).toBeDefined();
    expect(line).toContain('Setup finishes without it; until it is given, ');

    expect(line).toMatch(/(?:Type|or type) it in the terminal: cardea (?:setup model$|settings wizard studio )/);
  }
  // The keys come first, with how many there are and where they are typed.
  expect(review[0]).toBe(`You can finish setup now and add keys later. Keys still needed: ${missing.length}.`);

  expect(review[1]).toContain('open Terminal on the computer running Cardea');
  expect(review[2]).toContain('Enter keys only when asked, never in the browser or as part of a command');

  // Answers are grouped under the choice that asked them, by label.
  for (const heading of [
    'Assistants and roles',
    'The AI model',
    'Phone',
    'Where it runs',
    'Calendar and other tools',
  ]) {
    expect(review).toContain(heading);
  }
  expect(review).toContain('How it is built: the recommended set');
  expect(review).toContain('Business or personal name: Example Studio');
  expect(review).toContain('Conversation model: Google Gemini');
  expect(review.join('\n')).not.toMatch(/: (full|plivo|search_and_buy|this-machine|cloudflared)$/m);
});
