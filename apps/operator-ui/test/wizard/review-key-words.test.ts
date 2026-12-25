// @vitest-environment node
// PANT-3411: the browser wizard's review does not contradict itself about keys. The browser may take the model's
// key (D110), so its review says only that the next screen asks for it, and never "never in the browser". The
// terminal wizard keeps its own words. Both come from the real `wizard.next`, as the browser reads it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../../receptionist/src/core/main.ts';
import type { HomePath } from '../../../receptionist/src/home/resolve.ts';
import { createOperationContext } from '../../../receptionist/src/operations/context.ts';
import { operations } from '../../../receptionist/src/operations/index.ts';
import type { OperationServices } from '../../../receptionist/src/operations/types.ts';
import {
  BROWSER_MODEL_KEY_LINE,
  CONNECT_SECTION_TITLE,
  KEYS_SECTION_TITLE,
} from '../../../receptionist/src/wizard/steps/core.ts';
import type { WizardNext } from '../../src/api/operations';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const registry = createAdapterMechanism({ env: {} }).registry;

/** A first setup with a model and nothing else to connect: the model's key is the only one missing. */
const MODEL_ONLY: Record<string, string | boolean> = {
  brand: 'Example Studio',
  slug: 'studio',
  type: 'full',
  'model.skip': false,
  'phone.skip': true,
  'where.skip': true,
  'integrations.skip': true,
  'adapters.llm': 'llm.google',
};

/** The same with a phone carrier: the finished page asks for its keys too. */
const WITH_PHONE: Record<string, string | boolean> = {
  ...MODEL_ONLY,
  'phone.skip': false,
  'reach.phone': true,
};

/** The reply `wizard.next` gives once every step is answered the way Enter answers it. */
async function review(start: Record<string, string | boolean>): Promise<WizardNext> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-review-keys-')) as HomePath;
  scratch.push(home);
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = { ...start };
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as WizardNext;
    if (reply.next === null) return reply;
    let answered = false;
    for (const field of reply.next.fields) {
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

const keysCard = (reply: WizardNext): string[] =>
  reply.review_sections?.find((card) => card.title === KEYS_SECTION_TITLE)?.lines ?? [];

describe('the keys card of the browser review (PANT-3411)', () => {
  it('says the next page has a box for the model key, and nothing about a terminal, when that is the only key', async () => {
    const reply = await review(MODEL_ONLY);
    const card = keysCard(reply).join('\n');
    expect(card).toContain('Keys still needed: 1.');
    expect(card).toContain(BROWSER_MODEL_KEY_LINE);
    expect(card).not.toContain('never in the browser');
    expect(card).not.toContain('Paste it in the browser once setup is done');
    expect(card).not.toMatch(/terminal/i);

    // The terminal wizard keeps its own words.
    const terminal = reply.review.join('\n');
    expect(terminal).toContain('never in the browser');
    expect(terminal).toContain('type it in the terminal: cardea setup model');
    expect(terminal).not.toContain(BROWSER_MODEL_KEY_LINE);
  });

  it('points to the key forms and Settings for skipped connections', async () => {
    const phone = await review(WITH_PHONE);
    expect(keysCard(phone).join('\n')).toContain('phone provider');
    for (const reply of [phone, await review(MODEL_ONLY)]) {
      const text = reply.review_sections?.flatMap((card) => card.lines).join('\n');
      expect(text).not.toMatch(/terminal|cardea settings/i);
      expect(text).toContain('Settings → Connections');
      expect(text).toContain('Booking calendar');
      expect(text).toContain(BROWSER_MODEL_KEY_LINE);
    }
    // The phone left for later is one line of "Connect these next" (PANT-3458), with the row its button is on.
    const connect = (await review(MODEL_ONLY)).review_sections?.find((card) => card.title === CONNECT_SECTION_TITLE);
    expect(connect?.lines.find((line) => line.startsWith('Phone: '))).toContain('Phone line and messages');
  });
});
