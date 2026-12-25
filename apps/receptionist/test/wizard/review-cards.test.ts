// PANT-3165 (walkthrough #7): the review is one short card per section with only the decisions. An
// answer left empty, a default the plan filled in without asking, an integration not taken and a
// capability no adapter serves are left out; the character reads the mode chosen; the calendar policy
// note is in the docs, not on the review; Cal.com as calendar and booking is one key.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { buildWizardPlan, type PlanField } from '../../src/wizard/plan.js';
import {
  CONNECT_SECTION_TITLE,
  CREATE_SECTION_TITLE,
  KEYS_SECTION_TITLE,
  presetOf,
  reviewText,
} from '../../src/wizard/steps/core.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface NextReply {
  next: {
    id: string;
    fields: {
      name: string;
      kind: string;
      choices?: string[];
      default?: string | boolean;
      suggested?: string | boolean;
    }[];
  } | null;
  review: string[];
  review_sections: { title: string; lines: string[] }[];
  problems: unknown[];
}

/** The walkthrough's choices: a Plivo number bought in the US, Cal.com for calendar and booking, a character. */
const WALKTHROUGH: Record<string, string | boolean> = {
  brand: 'Example Studio',
  slug: 'studio',
  type: 'full',
  'phone.skip': false,
  'where.skip': false,
  'integrations.skip': false,
  'character.skip': false,
  'reach.phone': true,
  'reach.carrier': 'plivo',
  'numbers.plivo.number_choice': 'search_and_buy',
  'adapters.llm': 'llm.google',
  'adapters.calendar': 'calendar.calcom',
  'adapters.booking': 'booking.calcom',
  'meetings.invite_address': 'desk@example.com',
};

const registry = createAdapterMechanism({ env: {} }).registry;

/** The review the browser shows once every step is answered the way Enter answers it, with the plan's fields. */
async function browserReview(
  chosen: Record<string, string | boolean>,
): Promise<{ reply: NextReply; fields: readonly PlanField[]; notes: readonly string[] }> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-review-cards-')) as HomePath;
  scratch.push(home);
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = { ...chosen };
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
    if (reply.next === null) {
      const plan = buildWizardPlan(registry, presetOf(answers), answers);
      return { reply, fields: plan.steps.flatMap((step) => step.fields), notes: plan.notes ?? [] };
    }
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

describe('the review as short decision cards', () => {
  it('gives one card per section, with only the decisions', async () => {
    const { reply, fields, notes } = await browserReview(WALKTHROUGH);
    const cards = reply.review_sections;
    const text = reply.review.join('\n');

    expect(reviewText(cards).join('\n')).not.toMatch(/terminal|cardea settings/i);
    expect(text).toContain('cardea settings wizard');
    // The keys, the stack, what Create does and what to connect next have the browser's own words (PANT-3458).
    const browserOnly = new Set([KEYS_SECTION_TITLE, 'How it is built', CREATE_SECTION_TITLE, CONNECT_SECTION_TITLE]);
    for (const card of cards.filter((one) => !browserOnly.has(one.title))) {
      expect(text).toContain(card.lines.join('\n'));
    }
    expect(new Set(cards.map((card) => card.title)).size).toBe(cards.length);
    for (const card of cards) expect(card.lines.length, card.title).toBeGreaterThan(0);

    // No empty answers, no unasked defaults, no integrations not taken, no capability without an adapter.
    expect(text).not.toContain('none given');
    expect(text).not.toContain('not available in this build');
    expect(text).not.toMatch(/^(Translation|Contact book|Sales outreach tool|Meeting notes service): None$/m);
    for (const field of fields.filter((f) => f.silent === true && f.default !== undefined && f.default !== '')) {
      const label = field.label.replace(/[?:]\s*$/, '');
      expect(
        reply.review.filter((line) => line.startsWith(`${label}: `)),
        field.name,
      ).toEqual([]);
    }

    // The phone card reads as the decisions taken.
    const phone = cards.find((card) => card.title === 'Phone')?.lines ?? [];
    expect(phone).toEqual(
      expect.arrayContaining([
        'Carrier: Plivo',
        'Number: Buy a new number',
        'Country (two letters, like US): US',
        'How the phone company reaches this machine: A free temporary link (recommended)',
      ]),
    );

    // The character reads the mode chosen, never "None" beside it.
    const character = cards.find((card) => card.title === 'Character')?.lines ?? [];
    expect(character).toEqual(['Which character: Cardea’s plain character']);

    // The calendar policy is in the docs, not on the review.
    expect([...reply.review, ...notes].join('\n')).not.toContain('cardea policy import');

    // Cal.com as calendar and booking is one key.
    const keys = cards.find((card) => card.title === KEYS_SECTION_TITLE)?.lines ?? [];
    expect(keys.filter((line) => line.includes('Cal.com API key'))).toHaveLength(1);

    // About a third of the walkthrough's 95 lines, nearly all of them the keys still to type. The assistants
    // and roles card (PANT-3336) and the model's own card (PANT-3395) add a few.
    expect(reply.review.length).toBeLessThan(76);
  });

  it('reads back Google listening, which costs money, and not the captions it starts with', async () => {
    const line = /^How it listens in Google Meet: /m;
    expect((await browserReview(WALKTHROUGH)).reply.review.join('\n')).not.toMatch(line);
    const google = await browserReview({ ...WALKTHROUGH, 'meetings.hearing': 'stt.google' });
    expect(google.reply.review.join('\n')).toMatch(line);
  });

  it('reads a character turned off as off, with no adapter line', async () => {
    const { reply } = await browserReview({ ...WALKTHROUGH, 'character.mode': 'none' });
    const character = reply.review_sections.find((card) => card.title === 'Character')?.lines ?? [];
    expect(character).toHaveLength(1);
    expect(character[0]).toMatch(/^Which character: /);
    expect(reply.review).not.toContain('Character: None');
  });
});
