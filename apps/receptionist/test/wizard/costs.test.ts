// PANT-3164 (persona finding f14): the wizard gives costs, not only names them. The carrier, number and
// speech key steps show dated typical prices, and the review adds them up in one monthly line. Both front
// ends read the same plan and the same review lines, so the browser walk here stands for the terminal too.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CARRIER_PRICES, DEEPGRAM_PRICE, GEMINI_LIVE_PRICE, PRICES_AS_OF, usd } from '../../src/adapters/prices.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { COST_LINE_START, monthlyCostLine } from '../../src/wizard/costs.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const registry = createAdapterMechanism({ env: {} }).registry;

interface Field {
  name: string;
  kind: string;
  choices?: string[];
  default?: string | boolean;
  suggested?: string | boolean;
}
interface NextReply {
  next: { id: string; help?: string; fields: Field[] } | null;
  review: string[];
  problems: unknown[];
}

const IDENTITY = { brand: 'Example Studio', slug: 'studio', blurb: 'A small studio' };

/** Walks the browser wizard from `given`, pressing Enter at every other question; the help shown and the review. */
async function walk(given: Record<string, string | boolean>): Promise<{ help: Map<string, string>; review: string[] }> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-costs-')) as HomePath;
  scratch.push(home);
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = { ...IDENTITY, ...given };
  const help = new Map<string, string>();
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
    if (reply.next === null) return { help, review: reply.review };
    help.set(reply.next.id, reply.next.help ?? '');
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

const costLines = (review: readonly string[]) => review.filter((line) => line.startsWith(COST_LINE_START));
const flat = (text: string) => text.replace(/\s+/g, ' ');

/** Every step help a plan shows for `answers`, by step id. */
function planHelp(answers: Record<string, string | boolean>): Map<string, string> {
  const plan = buildWizardPlan(registry, presetOf(answers), answers);
  return new Map(plan.steps.map((step) => [step.id, flat(step.help ?? '')]));
}

const PHONE = { ...IDENTITY, type: 'full', 'phone.skip': false, 'reach.phone': true };
/** The phone answers with a carrier taken, so its account, number and call steps are in the plan. */
const onCarrier = (carrier: string) => ({
  ...PHONE,
  'reach.carrier': carrier,
  'adapters.channel': `channel.phone-${carrier}`,
  'adapters.numbers': `numbers.${carrier}`,
});

describe('PANT-3164 dated prices before the first spend', () => {
  it('the carrier step gives each carrier a number and a minute price, dated, billed by the carrier', () => {
    const help = [...planHelp(PHONE).values()].find((text) => text.includes('Phone companies charge'));
    expect(help).toBeDefined();
    expect(help).toContain(`Typical prices as of ${PRICES_AS_OF}, billed by the phone company and the speech`);
    expect(help).toContain('not Cardea');
    expect(help).toContain(
      'Plivo: a US number is about $0.50 a month and calls about $0.0055 a minute, plus Deepgram for speech',
    );
    expect(help).toContain(
      'Twilio: a US number is about $1.15 a month and calls about $0.0785 a minute, speech included.',
    );
  });

  it("the number step states the chosen carrier's prices and that the carrier bills them", () => {
    for (const carrier of ['plivo', 'twilio']) {
      const help = planHelp(onCarrier(carrier)).get(`numbers.${carrier}.number`);
      const price = CARRIER_PRICES[carrier];
      expect(help, carrier).toContain(
        `Typical prices as of ${PRICES_AS_OF}: a US number on ${price?.name} is about ${usd(price?.numberMonthly ?? 0)} a month`,
      );
      expect(help, carrier).toContain(`billed by ${price?.name}, not Cardea.`);
    }
  });

  it('the Plivo calls step prices Deepgram before it asks for the speech key', () => {
    const help = planHelp(onCarrier('plivo')).get('channel.phone-plivo.calls');
    expect(help).toContain(
      `Deepgram costs about ${usd(DEEPGRAM_PRICE.listenMinute)} a minute of call to listen, and about ${usd(DEEPGRAM_PRICE.speakMinute)} a minute more`,
    );
    expect(help).toContain(`as of ${PRICES_AS_OF}; billed by Deepgram, not Cardea`);
  });
});

describe('PANT-3164 the review adds up what it will cost each month', () => {
  it('a Plivo number with Gemini: number, minutes, speech and model, summed and dated', async () => {
    const { review } = await walk({
      ...PHONE,
      'reach.carrier': 'plivo',
      'where.skip': false,
      'adapters.llm': 'llm.google',
    });
    const [line, ...more] = costLines(review);
    expect(more).toEqual([]);
    expect(line).toMatch(
      /^What this will cost you each month: about \$\d+\.\d\d for 100 calls of 3 minutes \(number \$0\.50, minutes \$1\.65, speech \$\d+\.\d\d, model \$\d+\.\d\d\), at typical prices as of December 2026\./,
    );
    expect(line).toContain('Billed by Plivo, Deepgram and Google, not Cardea');
    // The parts add up to the total.
    const amounts = [...(line ?? '').matchAll(/\$(\d+\.\d+)/g)].map((match) => Number(match[1]));
    const [total, ...parts] = amounts;
    expect(parts.reduce((sum, part) => sum + part, 0)).toBeCloseTo(total ?? 0, 1);
    expect(line).toContain(`speech ${usd(300 * (DEEPGRAM_PRICE.listenMinute + DEEPGRAM_PRICE.speakMinute))}`);
    // The review is the last thing before "Create": the cost line closes it.
    expect(review.at(-1)).toBe(line);
  });

  it('Twilio counts its speech in the minutes and bills no separate speech service', async () => {
    const { review } = await walk({
      ...PHONE,
      'reach.carrier': 'twilio',
      'where.skip': false,
      'adapters.llm': 'llm.google',
    });
    const [line] = costLines(review);
    expect(line).toMatch(/\(number \$1\.15, minutes \$23\.55, model \$\d+\.\d\d\)/);
    expect(line).not.toContain('speech $');
    expect(line).toContain('Billed by Twilio and Google, not Cardea');
  });

  it('Gemini Live as the voice is priced as the speech', () => {
    // The wizard refuses Gemini Live while it fails the safety run, so its price is read from the line itself.
    const answers = {
      ...onCarrier('plivo'),
      'numbers.plivo.number_choice': 'search_and_buy',
      'adapters.voice_runtime': 'voice_runtime.gemini_live',
      'adapters.llm': 'llm.google',
    };
    const line = monthlyCostLine(buildWizardPlan(registry, presetOf(answers), answers).steps, answers);
    expect(line).toContain(`speech ${usd(300 * GEMINI_LIVE_PRICE.minute)}`);
    expect(line).toContain('Billed by Plivo and Google, not Cardea');
    expect(line).not.toContain('Deepgram');
  });

  it('a model whose cost is not known is named and left out of the sum', () => {
    const answers = { ...IDENTITY, 'where.skip': false, 'adapters.llm': 'llm.google', 'llm.google.model': 'other' };
    const line = monthlyCostLine(buildWizardPlan(registry, presetOf(answers), answers).steps, answers);
    expect(line).toBe(`${COST_LINE_START} not known. The cost of the model is not known and not counted.`);
  });

  it('no number bought means no monthly number fee', async () => {
    const { review } = await walk({
      ...PHONE,
      'reach.carrier': 'plivo',
      'numbers.plivo.number_choice': 'skip',
      'where.skip': true,
    });
    const [line] = costLines(review);
    expect(line).toMatch(/\(minutes \$1\.65, speech \$\d+\.\d\d\)/);
    expect(line).not.toContain('number $');
  });

  it('B6.6: Enter through every section skipped costs nothing, and the line says so', async () => {
    const { review } = await walk({ 'phone.skip': true, 'where.skip': true, 'integrations.skip': true });
    expect(costLines(review)).toEqual(['What this will cost you each month: nothing. No paid service is connected.']);
  });
});
