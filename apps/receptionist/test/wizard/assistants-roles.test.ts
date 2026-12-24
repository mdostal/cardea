// PANT-3336 (D108): setup walks the assistant, the role, which assistant holds it, the knowledge it reads by
// level, then phone, calendar and where it runs: at the terminal and in the browser, once with one assistant
// for all roles and once with one each (the default). A pairing across the wall is confirmed at the terminal;
// from a browser it only creates the pending approval (D41).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { readAssistants } from '../../src/assistants/store.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { apiClient } from '../support/control-clients.js';
import { type SetupHome, setupHome } from './setup-support.js';
import { scriptedPrompter } from './support.js';

/** Each numbered choice skipped, so a run stops at what this test is about. */
const SKIPPED = {
  'phone.skip': true,
  'where.skip': true,
  'integrations.skip': true,
  'character.skip': true,
} satisfies Answers;

const SHARED = { 'assistant.mode': 'shared', 'assistant.slug': 'desk', 'assistant.name': 'Front Desk' };

/** The terminal: `init` for the first receptionist, `receptionist add` after; Enter for anything not given. */
async function atTerminal(h: SetupHome, slug: string, replies: Answers, first = false) {
  const prompter = scriptedPrompter({
    slug,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    ...SKIPPED,
    ...replies,
  });
  const result = await h.run(first ? ['init'] : ['receptionist', 'add', slug], (answers, scope) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers, ...(scope ? { scope } : {}) }),
  );
  return { ...result, prompter };
}

/** The questions from the type up to the first numbered choice, in the order they were asked. */
const roleQuestions = (asked: readonly string[]) =>
  asked.slice(asked.indexOf('assistant.mode'), asked.indexOf('phone.skip') + 1);

/** The steps the browser's wizard shows for these answers, from the type up to the phone. */
async function browserSteps(h: SetupHome, answers: Answers): Promise<string[]> {
  const reply = await apiClient({ home: h.home, services: h.services }, { scopes: ['read'] }).post('wizard.next', {
    answers,
  });
  expect(reply.error).toBeUndefined();
  const ids = (reply.data as { steps: { id: string }[] }).steps.map((step) => step.id);
  return ids.slice(ids.indexOf('assistant'), ids.indexOf('choice.phone') + 1);
}

/** The stored pairings, role by role: the assistant that holds it and whether it was written. */
async function pairings(h: SetupHome) {
  const { pairings } = await readAssistants(h.home);
  return Object.fromEntries(pairings.map((p) => [p.role, { assistant: p.defaultAssistant, stored: !p.derived }]));
}

// These tests build several databases each; a saturated host needs the headroom.
describe('PANT-3336 setup: assistants, roles, pairing', { timeout: 120_000 }, () => {
  it('one each (the default): each role is locked to its own assistant, at the terminal and in the browser', async () => {
    const h = setupHome();
    const studio = await atTerminal(h, 'studio', {}, true);
    expect(studio.err).toBe('');
    expect(studio.code).toBe(0);
    // The pairing is visible even when only one assistant is available.
    expect(roleQuestions(studio.prompter.asked)).toEqual([
      'assistant.mode',
      'persona.sound',
      'persona.offers',
      'character.skip',
      'type',
      'role.template',
      'blurb',
      'knowledge.public',
      'role.assistant',
      'where.models',
      'practice.caller',
      'phone.skip',
    ]);
    const personal = await atTerminal(h, 'personal', { 'role.template': 'general-screener' });
    expect(personal.err).toBe('');
    expect(personal.code).toBe(0);
    expect(personal.prompter.shown).toEqual(expect.arrayContaining(['Assistants: One each']));

    expect(await pairings(h)).toEqual({
      studio: { assistant: 'studio', stored: false },
      personal: { assistant: 'personal', stored: false },
    });
    // The role's knowledge, by level: the external receptionist reads public, the screener keeps the base.
    expect((await h.settings('studio')).knowledge).toEqual({ levels: ['public'] });
    expect((await h.settings('personal')).knowledge).toBeUndefined();

    // The browser shows the same steps in the same order; the pairing step is answered without asking.
    expect(await browserSteps(h, { slug: 'remote', brand: 'Remote', blurb: 'r' })).toEqual([
      'assistant',
      'sound',
      'choice.character',
      'adapters.character',
      'character',
      'type',
      'role',
      'knowledge',
      'pairing',
      'where.models',
      'adapters.llm',
      'practice',
      'choice.phone',
    ]);
  });

  it('one for all roles: every role is paired with the shared assistant, at the terminal and in the browser', async () => {
    const h = setupHome();
    const studio = await atTerminal(h, 'studio', SHARED, true);
    expect(studio.err).toBe('');
    expect(studio.code).toBe(0);
    expect(roleQuestions(studio.prompter.asked)).toEqual([
      'assistant.mode',
      'assistant.slug',
      'assistant.name',
      'persona.sound',
      'persona.offers',
      'character.skip',
      'type',
      'role.template',
      'blurb',
      'knowledge.public',
      'role.assistant',
      'role.allow.desk',
      'role.allow.studio',
      'where.models',
      'practice.caller',
      'phone.skip',
    ]);
    // The second run suggests the stored assistant; Enter takes it.
    const personal = await atTerminal(h, 'personal', { 'assistant.mode': 'shared' });
    expect(personal.err).toBe('');
    expect(personal.code).toBe(0);

    const { assistants } = await readAssistants(h.home);
    expect(assistants.find((a) => a.slug === 'desk')).toMatchObject({ name: 'Front Desk', derived: false });
    expect(await pairings(h)).toEqual({
      studio: { assistant: 'desk', stored: true },
      personal: { assistant: 'desk', stored: true },
    });

    expect(await browserSteps(h, { slug: 'remote', brand: 'Remote', blurb: 'r', 'assistant.mode': 'shared' })).toEqual([
      'assistant',
      'assistant.shared',
      'sound',
      'choice.character',
      'adapters.character',
      'character',
      'type',
      'role',
      'knowledge',
      'pairing',
      'where.models',
      'adapters.llm',
      'practice',
      'choice.phone',
    ]);
  });

  it('a pairing across the wall is confirmed at the terminal; --yes and the browser do not take it', async () => {
    const h = setupHome();
    // The shared assistant holds a role for the team, confirmed by a person at the terminal.
    const team = await atTerminal(h, 'team', { ...SHARED, 'role.template': 'internal-assistant' }, true);
    expect(team.err).toBe('');
    expect(team.code).toBe(0);
    // An outside role on the same assistant crosses the wall.
    const front = { brand: 'Front Desk', blurb: 'For callers.', ...SHARED, 'role.assistant': 'desk' };

    // A script with --yes is refused, and nothing is created.
    const file = join(h.home, 'front.answers');
    writeFileSync(
      file,
      Object.entries({ ...front, 'recording.audio_default': false })
        .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
        .join('\n'),
    );
    const scripted = await h.run(['receptionist', 'add', 'front', '--yes', '--answers', file]);
    expect(scripted.code).toBe(1);
    expect(scripted.err).toContain('--yes does not apply (D41)');
    expect((await h.rows()).map((row) => row.slug)).toEqual(['team']);

    // From a browser, it waits as a pending approval; nothing is created.
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.services });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.services, approvals }),
    });
    await app.ready();
    onCleanup(() => app.close());
    const pending = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/receptionist.add',
      headers: bearer(TOKEN),
      payload: { slug: 'front', ...front },
    });
    expect(pending.statusCode).toBe(202);
    expect(JSON.stringify(pending.json())).toContain('pending_approval');
    expect((await h.rows()).map((row) => row.slug)).toEqual(['team']);

    // A person at the terminal sees the warning on the review and confirms it.
    const person = await atTerminal(h, 'front', front);
    expect(person.err).toBe('');
    expect(person.code).toBe(0);
    expect(person.prompter.shown.join('\n')).toContain(
      'assistant desk would answer both for people outside and for the team',
    );
    expect(await pairings(h)).toEqual({
      team: { assistant: 'desk', stored: true },
      front: { assistant: 'desk', stored: true },
    });
  });

  it('two assistants, three roles: one screens, the other sells and works with the team (PANT-3343)', async () => {
    const h = setupHome();
    const screener = await atTerminal(h, 'screener', { 'role.template': 'general-screener' }, true);
    expect(screener.err).toBe('');
    const ada = { 'assistant.mode': 'shared', 'assistant.slug': 'ada', 'assistant.name': 'Ada' };
    const sales = await atTerminal(h, 'sales', { ...ada, 'role.template': 'sales' });
    expect(sales.err).toBe('');
    // The same assistant for the team: a person at the terminal sees the warning and confirms.
    const inside = await atTerminal(h, 'inside', { ...ada, 'role.template': 'internal-assistant' });
    expect(inside.err).toBe('');
    expect(inside.prompter.shown.join('\n')).toContain(
      'assistant ada would answer both for people outside and for the team',
    );

    expect(await pairings(h)).toEqual({
      screener: { assistant: 'screener', stored: false },
      sales: { assistant: 'ada', stored: true },
      inside: { assistant: 'ada', stored: true },
    });
    // The same assistant, and still two walls: the sales role reads what a guest may hear and nothing above it.
    expect((await h.settings('sales')).knowledge).toEqual({ levels: ['public'] });
    expect((await h.settings('inside')).knowledge).toMatchObject({ levels: expect.arrayContaining(['private']) });
  });

  it('stores backup assistants and checks their audience even when the default is local', async () => {
    const h = setupHome();
    expect(
      (
        await atTerminal(
          h,
          'team',
          { ...SHARED, 'role.template': 'internal-assistant', 'knowledge.private': false },
          true,
        )
      ).err,
    ).toBe('');
    expect((await h.settings('team')).knowledge).toEqual({ levels: ['public', 'role', 'receptionist'] });
    const backup = { ...SHARED, 'role.assistant': 'front', 'role.allow.desk': true, 'knowledge.public': false };
    const op = operations.get('receptionist.add');
    expect(
      await op?.approvalRequiredWhen?.({ ...backup, slug: 'front', brand: 'Front', blurb: '' }, {
        home: h.home,
      } as never),
    ).toBe(true);
    expect((await atTerminal(h, 'front', backup)).err).toBe('');
    expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'front')).toMatchObject({
      defaultAssistant: 'front',
      allowed: ['desk'],
    });
    expect((await h.settings('front')).knowledge).toEqual({ levels: [] });
  });

  it('receptionist.add asks for approval for a role for the team, or a pairing across the wall', async () => {
    const h = setupHome();
    expect((await atTerminal(h, 'studio', SHARED, true)).code).toBe(0);
    const op = operations.get('receptionist.add');
    const check = { home: h.home } as never;
    const base = { slug: 'other', brand: 'Other', blurb: 'o' };
    expect(await op?.approvalRequiredWhen?.(base, check)).toBe(false);
    // One for all roles, on the same side of the wall as what the assistant holds already.
    expect(
      await op?.approvalRequiredWhen?.({ ...base, 'assistant.mode': 'shared', 'role.assistant': 'desk' }, check),
    ).toBe(false);
    expect(await op?.approvalRequiredWhen?.({ ...base, 'role.template': 'internal-assistant' }, check)).toBe(true);
    expect(await op?.approvalRequiredWhen?.({ ...base, 'role.knowledge': 'public,role' }, check)).toBe(true);
  });
});
