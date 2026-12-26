// PANT-3458 (f14, f29, f58, f77, f114, f116, f117): the browser's review says plainly what happens next.
// 1. Where the model runs is read from the model chosen, on both surfaces; a model online after "own computer" says
//    each conversation goes to its company. 2. Calendly as calendar and booking is one key in the browser.
// 3. Parts left for later are one "Connect these next" card. 4. A new receptionist's review opens with what Create
// does. 5. The keys card says once that the next page has a box for each key, and names each account plainly.
// Every review comes from the real `wizard.next`, as the browser and the terminal read it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import {
  BROWSER_MODEL_KEY_LINE,
  CONNECT_SECTION_TITLE,
  CREATE_SECTION_TITLE,
  createSectionLines,
  KEYS_SECTION_TITLE,
  plainKeyName,
} from '../../src/wizard/steps/core.js';

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Card {
  title: string;
  lines: string[];
}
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
  review_sections: Card[];
  problems: unknown[];
}

const registry = createAdapterMechanism({ env: {} }).registry;

/** The reply `wizard.next` gives once every step is answered the way Enter answers it. */
async function review(chosen: Record<string, string | boolean>): Promise<NextReply> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-review-next-')) as HomePath;
  scratch.push(home);
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = { ...chosen };
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers })) as NextReply;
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

const BASE = { brand: 'Example Studio', slug: 'studio', type: 'full' } as const;
const card = (reply: NextReply, title: string): string[] =>
  reply.review_sections.find((one) => one.title === title)?.lines ?? [];
const browserText = (reply: NextReply): string => reply.review_sections.flatMap((one) => one.lines).join('\n');

it('promises no charge only when no number is named to buy and no server is rented', () => {
  const free = 'Creating it charges nothing.';
  expect(createSectionLines({})).toContain(free);
  expect(createSectionLines({ 'phone.number': '+12025550199' })).not.toContain(free);
  expect(createSectionLines({ 'phone.buy': 'first_match' })).not.toContain(free);
  expect(createSectionLines({ 'where.place': 'rent-server' })).not.toContain(free);
});

describe('where the model runs (point 1, f14)', () => {
  it('says a model online runs at its company, and that the conversation goes there, after "own computer"', async () => {
    const reply = await review({ ...BASE, 'model.skip': false, 'where.models': 'local', 'adapters.llm': 'llm.google' });
    const model = card(reply, 'The AI model');
    expect(model).toContain('Where the model runs: online, at Google');
    expect(model.join('\n')).toMatch(
      /You chose your own computer, but .* runs online: each conversation is sent to Google\./,
    );
    expect(model.join('\n')).not.toContain('On your own computer or server');
    // The terminal reads the same.
    const terminal = reply.review.join('\n');
    expect(terminal).toContain('Where the model runs: online, at Google');
    expect(terminal).toContain('each conversation is sent to Google.');
    expect(terminal).not.toContain('Where the model runs: On your own computer');
  });

  it('says a model on your own computer runs there, with nothing sent to a company', async () => {
    const reply = await review({
      ...BASE,
      'model.skip': false,
      'where.models': 'local',
      'adapters.llm': 'llm.openai-compatible',
    });
    expect(card(reply, 'The AI model')).toContain('Where the model runs: On your own computer or server');
    expect(browserText(reply)).not.toContain('is sent to');
    expect(reply.review.join('\n')).toContain('Where the model runs: On your own computer or server');
  });

  it('says nothing about your own computer when an online model was chosen online', async () => {
    const reply = await review({
      ...BASE,
      'model.skip': false,
      'where.models': 'hosted',
      'adapters.llm': 'llm.openai',
    });
    expect(card(reply, 'The AI model')).toContain('Where the model runs: online, at OpenAI');
    expect(browserText(reply)).not.toContain('You chose your own computer');
  });
});

describe('Calendly as calendar and booking (point 2, f117)', () => {
  const CALENDLY = {
    ...BASE,
    'model.skip': true,
    'integrations.skip': false,
    'adapters.calendar': 'calendar.calendly',
    'adapters.booking': 'booking.calendly',
    'meetings.invite_address': 'desk@example.com',
  };

  it('lists the one key once in the browser, with what it is for and every scope it needs', async () => {
    const reply = await review(CALENDLY);
    const keys = card(reply, KEYS_SECTION_TITLE);
    expect(keys).toContain('You can finish setup now and add keys later. Keys still needed: 1.');
    const calendly = keys.filter((line) => line.includes('Calendly'));
    expect(calendly).toHaveLength(1);
    expect(calendly[0]).toMatch(/^A key from your Calendly account \(Personal access token\): one key for both/);
    expect(calendly[0]).toContain('reads your free times and books meetings');
    for (const scope of [
      'users:read',
      'scheduled_events:read',
      'event_types:read',
      'scheduled_events:write',
      'scheduling_links:write',
    ]) {
      expect(calendly[0]).toContain(scope);
    }
  });

  it('keeps the two keys, and their two commands, at the terminal', async () => {
    const terminal = (await review(CALENDLY)).review.join('\n');
    expect(terminal).toContain('Keys still needed: 2.');
    expect(terminal).toContain('cardea settings wizard studio calendar');
    expect(terminal).toContain('cardea settings wizard studio booking');
  });
});

describe('the parts left for later (point 3, f58)', () => {
  it('are one "Connect these next" card after talking first, which skipped nothing itself', async () => {
    const reply = await review({ ...BASE, 'talk.first': true });
    const text = browserText(reply);
    expect(text).not.toMatch(/skipped/i);
    expect(reply.review_sections.filter((one) => one.title === CONNECT_SECTION_TITLE)).toHaveLength(1);
    for (const title of ['Phone', 'Where it runs', 'Calendar and other tools', 'Character']) {
      expect(reply.review_sections.map((one) => one.title)).not.toContain(title);
    }
    const connect = card(reply, CONNECT_SECTION_TITLE);
    expect(connect[0]).toBe(
      'You can talk to it without these. Connect each one when you want it, in Settings → Connections.',
    );
    expect(connect.slice(1)).toEqual([
      expect.stringMatching(
        /^Phone: gives you a number people can call\. Press Connect beside Phone line and messages\.$/,
      ),
      expect.stringMatching(/^Where it runs: .*Press Change beside Memory\.$/),
      expect.stringMatching(/^Calendar and other tools: .*Meeting invitations or Booking calendar\.$/),
      expect.stringMatching(/^Character: .*Press Connect beside Character\.$/),
    ]);
    // The terminal keeps its own words.
    expect(reply.review.join('\n')).toContain('Skipped for now. To set it up later, in the terminal:');
  });

  it('say the person left them when they chose to', async () => {
    const reply = await review({
      ...BASE,
      'model.skip': false,
      'adapters.llm': 'llm.google',
      'phone.skip': true,
      'where.skip': true,
      'integrations.skip': true,
      'character.skip': true,
    });
    const connect = card(reply, CONNECT_SECTION_TITLE);
    expect(connect[0]).toBe('You left these for later. Connect each one when you want it, in Settings → Connections.');
    expect(connect).toHaveLength(5);
    expect(browserText(reply)).not.toContain('Skipped for now');
  });
});

describe('what pressing Create does (point 4, f77)', () => {
  it('opens a new receptionist’s browser review, and is not on the terminal', async () => {
    const reply = await review({ ...BASE, 'talk.first': true });
    expect(reply.review_sections[0]).toEqual({
      title: CREATE_SECTION_TITLE,
      lines: [
        'Cardea makes the assistant. Then you can talk to it here in the browser, by voice or by typing.',
        'Creating it charges nothing.',
      ],
    });
    expect(reply.review.join('\n')).not.toContain('charges nothing');
  });
});

describe('the keys card (point 5, f114, f116)', () => {
  const TWILIO = {
    ...BASE,
    'model.skip': false,
    'adapters.llm': 'llm.google',
    'phone.skip': false,
    'reach.phone': true,
    'reach.carrier': 'twilio',
  };

  it('says once that the next page has a box for each key, after the assistant is made', async () => {
    const keys = card(await review(TWILIO), KEYS_SECTION_TITLE);
    expect(keys.filter((line) => line.includes(BROWSER_MODEL_KEY_LINE))).toHaveLength(1);
    expect(keys[1]).toBe(BROWSER_MODEL_KEY_LINE);
    expect(BROWSER_MODEL_KEY_LINE).toContain('a box for each key and a link to where to get it');
    expect(BROWSER_MODEL_KEY_LINE).toContain('The assistant already exists by then.');
    expect(keys.join('\n')).not.toContain('The next screen asks for it.');
  });

  it('names the account in plain words before the provider’s own term', async () => {
    const reply = await review(TWILIO);
    const keys = card(reply, KEYS_SECTION_TITLE);
    expect(keys).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Your Twilio account ID \(Account SID\): /),
        expect.stringMatching(/^Your Twilio account’s secret token \(Auth Token\): /),
        expect.stringMatching(/^A key from your Google account \(API key\): /),
      ]),
    );
    // The terminal keeps the provider's terms first.
    expect(reply.review.join('\n')).toContain('Account SID (Twilio numbers): ');
  });

  it('knows the accounts by provider, and leaves one it does not know to the old words', () => {
    expect(plainKeyName('numbers.plivo.AUTH_ID')).toBe('Your Plivo account ID');
    expect(plainKeyName('numbers.plivo.AUTH_TOKEN')).toBe('Your Plivo account’s secret token');
    expect(plainKeyName('booking.calcom.API_KEY')).toBe('A key from your Cal.com account');
    expect(plainKeyName('stt.unknown.API_KEY')).toBeUndefined();
  });
});
