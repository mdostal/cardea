// PANT-3395 (D108): setup asks who answers, what they do, who they answer for, what each role may know and who does
// what, at the terminal and in the browser, and makes every role of the run together or none. Answers files of
// before (PANT-3336, one role a run) set up what they did. A role for the team, or an assistant on both sides of
// the wall, is confirmed at the terminal; from a browser it only creates the pending approval (D41).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { readAssistants, readShownNames } from '../../src/assistants/store.js';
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

/** Each section skipped, so a run stops at what this test is about. */
const SKIPPED = {
  'model.skip': true,
  'phone.skip': true,
  'where.skip': true,
  'integrations.skip': true,
  'character.skip': true,
} satisfies Answers;

/** An answers file of before PANT-3395: one assistant for all roles. */
const SHARED = { 'assistant.mode': 'shared', 'assistant.slug': 'desk', 'assistant.name': 'Front Desk' };

/** Two assistants and three roles in one run: Nora outside, Ada selling and with the team. */
const THREE_ROLES = {
  'assistant.1.name': 'Nora',
  'assistant.1.manner': 'warm',
  'assistant.1.more': true,
  'assistant.2.name': 'Ada',
  'assistant.2.manner': 'brief',
  roles: 'external-receptionist,sales,internal-assistant',
  'role.external-receptionist.assistants': 'nora',
  'role.sales.assistants': 'nora,ada',
  'role.sales.usual': 'ada',
  'role.internal-assistant.assistants': 'nora',
} satisfies Answers;

const collectorFor = (h: SetupHome, replies: Answers) => {
  const prompter = scriptedPrompter({ brand: 'Example Studio', ...SKIPPED, ...replies });
  return {
    prompter,
    collect: ((answers, scope) =>
      collectAnswers({
        registry: h.mechanism.registry,
        prompter,
        answers,
        ...(scope ? { scope } : {}),
      })) satisfies Parameters<SetupHome['run']>[1],
  };
};

/** The terminal: `init` for the first receptionist, `receptionist add` after; Enter for anything not given. */
async function atTerminal(h: SetupHome, slug: string, replies: Answers, first = false) {
  const { prompter, collect } = collectorFor(h, { slug, ...replies });
  const result = await h.run(first ? ['init'] : ['receptionist', 'add', slug], collect);
  return { ...result, prompter };
}

/** A run from an answers file, as a script gives it. */
async function fromFile(h: SetupHome, argv: string[], answers: Answers) {
  const file = join(h.home, '..', `answers-${argv.at(-1)}.yaml`);
  writeFileSync(
    file,
    Object.entries({ 'recording.audio_default': false, ...answers })
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
      .join('\n'),
  );
  return h.run([...argv, '--yes', '--answers', file]);
}

/** A person who reads what an approval would change and types what it asks for. */
const PERSON_AT_TERMINAL = {
  confirm: async () => true,
  isTerminal: true,
  ask: async (text: string) => /^Type "(.+?)"/.exec(text)?.[1] ?? 'yes',
};

/** The questions up to the model section, in the order they were asked. */
const roleQuestions = (asked: readonly string[]) => asked.slice(0, asked.indexOf('model.skip'));

interface WizardReply {
  next: { id: string; grid?: unknown; fields: { name: string; kind: string; default?: string | boolean }[] } | null;
  steps: { id: string; title: string }[];
  problems: { message: string }[];
}

async function wizardNext(h: SetupHome, answers: Answers): Promise<WizardReply> {
  const reply = await apiClient({ home: h.home, services: h.services }, { scopes: ['read'] }).post('wizard.next', {
    answers,
  });
  expect(reply.error).toBeUndefined();
  return reply.data as WizardReply;
}

/** The stored pairings, role by role: the assistant that holds it, the others allowed, and whether it was written. */
async function pairings(h: SetupHome) {
  const { pairings } = await readAssistants(h.home);
  return Object.fromEntries(
    pairings.map((p) => [p.role, { assistant: p.defaultAssistant, allowed: p.allowed, stored: !p.derived }]),
  );
}

/** The operator server over this home, as the browser reaches it. */
async function browser(h: SetupHome) {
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
  return async (operation: string, payload: Record<string, unknown>) => {
    const reply = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${operation}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: reply.statusCode, body: reply.json() as Record<string, unknown> };
  };
}

// These tests build several databases each; a saturated host needs the headroom.
describe('PANT-3395 setup: assistants, then roles, then who does what', { timeout: 120_000 }, () => {
  it('stores the library id of the character imported during setup on the usual assistant', async () => {
    const h = setupHome();
    const made = await atTerminal(
      h,
      'studio',
      {
        'assistant.1.name': 'Nora',
        'character.skip': false,
        'character.mode': 'default',
      },
      true,
    );
    expect(made.err).toBe('');
    expect(made.code).toBe(0);
    const { assistants } = await readAssistants(h.home);
    expect(assistants.find((a) => a.slug === 'nora')?.character).toBe('default');
  });

  it('one assistant and one role: a name and a manner, with no grid to fill in', async () => {
    const h = setupHome();
    const made = await atTerminal(h, 'studio', { 'assistant.1.name': 'Nora', 'assistant.1.manner': 'warm' }, true);
    expect(made.err).toBe('');
    expect(made.code).toBe(0);
    expect(roleQuestions(made.prompter.asked)).toEqual([
      'assistant.1.name',
      'assistant.1.manner',
      'assistant.1.more',
      'roles',
      'brand',
      'slug',
      'role.external-receptionist.knowledge',
    ]);
    expect(await pairings(h)).toEqual({ studio: { assistant: 'nora', allowed: [], stored: true } });
    const { assistants } = await readAssistants(h.home);
    expect(assistants.find((a) => a.slug === 'nora')).toMatchObject({
      name: 'Nora',
      personality: { tone: expect.stringContaining('Warm and friendly') },
    });
    expect((await h.settings('studio')).knowledge).toEqual({ levels: ['public'] });
  });

  it('two assistants, three roles: all made in one run, each with its own walls', async () => {
    const h = setupHome();
    const made = await atTerminal(h, 'studio', THREE_ROLES, true);
    expect(made.err).toBe('');
    expect(made.code).toBe(0);
    // The usual one is asked only for a role that several may do.
    expect(roleQuestions(made.prompter.asked).filter((name) => name.endsWith('.usual'))).toEqual(['role.sales.usual']);
    expect((await h.rows()).map((row) => [row.slug, row.state])).toEqual([
      ['studio', 'ready'],
      ['studio-sales', 'ready'],
      ['studio-team', 'ready'],
    ]);
    expect(await pairings(h)).toEqual({
      studio: { assistant: 'nora', allowed: [], stored: true },
      'studio-sales': { assistant: 'ada', allowed: ['nora'], stored: true },
      'studio-team': { assistant: 'nora', allowed: [], stored: true },
    });
    // The same assistant, and still two walls: the outside roles read what anyone may hear and nothing above it.
    expect((await h.settings('studio')).knowledge).toEqual({ levels: ['public'] });
    expect((await h.settings('studio-sales')).knowledge).toEqual({ levels: ['public'] });
    expect((await h.settings('studio-team')).knowledge).toMatchObject({
      levels: expect.arrayContaining(['private']),
    });
    // The review says what is made, and warns about the assistant on both sides.
    const review = made.prompter.shown.join('\n');
    expect(review).toContain(
      'This makes 3 roles: Front desk (studio), Sales (studio-sales) and Team assistant (studio-team)',
    );
    expect(review).toContain('assistant nora would answer both for people outside and for the team');
  });

  it("asks nothing about research: each role takes its template's start (PANT-3342)", async () => {
    const h = setupHome();
    const made = await atTerminal(h, 'studio', THREE_ROLES, true);
    expect(made.code).toBe(0);
    expect(made.prompter.asked.filter((name) => name.startsWith('research.'))).toEqual([]);
    expect((await h.settings('studio-sales')).research).toEqual({ depth: 'deep', drive: true });
    // The defaults store nothing.
    expect((await h.settings('studio')).research).toBeUndefined();
    expect((await h.settings('studio-team')).research).toBeUndefined();
  });

  it('a failure while the roles are paired takes all of them back', async () => {
    const h = setupHome();
    h.faults.arm('at-pairing', () => {
      throw new Error('disk full');
    });
    const failed = await atTerminal(h, 'studio', THREE_ROLES, true);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain('No receptionist was created');
    expect(await h.rows().catch(() => [])).toEqual([]);
    expect((await readAssistants(h.home).catch(() => ({ pairings: [] }))).pairings).toEqual([]);

    // The same answers work on the next try.
    const again = await atTerminal(h, 'studio', THREE_ROLES, true);
    expect(again.err).toBe('');
    expect(await h.rows()).toHaveLength(3);
  });

  it('wizard.next gives the browser the same pages, with tick boxes and a table', async () => {
    const h = setupHome();
    expect((await atTerminal(h, 'first', {}, true)).code).toBe(0);
    const first = await wizardNext(h, {});
    expect(first.steps.slice(0, 5).map((step) => [step.id, step.title])).toEqual([
      ['assistant.1', 'Who answers?'],
      ['roles', 'What should they do?'],
      ['identity', 'Who do they answer for?'],
      ['knowledge', 'What may each one know?'],
      ['who_does_what', 'Who does what?'],
    ]);
    // Answered page by page, as the browser does: each page's own answers, and its starting answer for the rest.
    const answers: Record<string, string | boolean> = {};
    const pages = new Map<string, NonNullable<WizardReply['next']>>();
    for (let page = 0; page < 9; page += 1) {
      const { next } = await wizardNext(h, answers);
      if (next === null || next.id === 'choice.model') break;
      pages.set(next.id, next);
      for (const field of next.fields)
        answers[field.name] =
          { ...THREE_ROLES, brand: 'Example Studio', slug: 'studio' }[field.name] ?? field.default ?? '';
    }
    expect([...pages.keys()]).toEqual([
      'assistant.1',
      'assistant.2',
      'roles',
      'identity',
      'knowledge',
      'who_does_what',
    ]);
    expect(pages.get('roles')?.fields).toMatchObject([{ kind: 'multi' }]);
    expect(pages.get('knowledge')?.fields.map((field) => field.kind)).toEqual(['multi', 'multi', 'multi']);
    expect(pages.get('who_does_what')?.grid).toEqual({
      rows: [
        ['Front desk', 'external-receptionist'],
        ['Sales', 'sales'],
        ['Team assistant', 'internal-assistant'],
      ].map(([label, id]) => ({ label, pick: `role.${id}.assistants`, usual: `role.${id}.usual` })),
    });
  });

  it('the usual one has to be ticked, and private notes are not offered for people outside', async () => {
    const h = setupHome();
    const pair = { ...THREE_ROLES, 'role.sales.assistants': 'nora' };
    const outside = await fromFile(h, ['init'], {
      slug: 'studio',
      brand: 'Example Studio',
      'role.external-receptionist.knowledge': 'public,private',
    });
    expect(outside.code).toBe(1);
    expect(outside.err).toContain('role.external-receptionist.knowledge must be one or more of: public');
    const refused = await fromFile(h, ['init'], {
      slug: 'studio',
      brand: 'Example Studio',
      ...pair,
      roles: 'external-receptionist,sales',
    });
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/usual/);
    expect(await h.rows().catch(() => [])).toEqual([]);
  });

  it('a role for the team from a browser waits, and is made once a person approves it at the terminal', async () => {
    const h = setupHome();
    expect((await atTerminal(h, 'studio', {}, true)).code).toBe(0);
    const post = await browser(h);
    const answers = {
      slug: 'office',
      brand: 'Example Office',
      ...SKIPPED,
      'recording.audio_default': false,
      'assistant.1.name': 'Ada',
      roles: 'external-receptionist,internal-assistant',
    };
    const pending = await post('receptionist.add', answers);
    expect(pending.status).toBe(202);
    const id = /"(?:approval_id|id)":"([^"]+)"/.exec(JSON.stringify(pending.body))?.[1] ?? '';
    expect(id).not.toBe('');
    expect(await h.rows()).toHaveLength(1);

    const approved = await h.run(['approve', id], undefined, PERSON_AT_TERMINAL);
    expect(approved.err).toBe('');
    expect(approved.code).toBe(0);
    expect((await h.rows()).map((row) => row.slug).sort()).toEqual(['office', 'office-team', 'studio']);
  });

  it('receptionist.add asks for approval for the team, private notes, own words or a crossed wall, and nothing else', async () => {
    const h = setupHome();
    expect((await atTerminal(h, 'studio', { 'assistant.1.name': 'Nora' }, true)).code).toBe(0);
    const op = operations.get('receptionist.add');
    const needs = (answers: Answers) =>
      op?.approvalRequiredWhen?.({ slug: 'other', brand: 'Other', ...answers }, { home: h.home } as never);
    expect(await needs({})).toBe(false);
    expect(await needs({ 'assistant.1.name': 'Nora', roles: 'external-receptionist,sales' })).toBe(false);
    expect(await needs({ roles: 'sales,internal-assistant' })).toBe(true);
    expect(await needs({ 'assistant.1.name': 'Ada', 'assistant.1.manner': 'own', 'assistant.1.words': 'Dry.' })).toBe(
      true,
    );
    // The keys of older files are read the same way.
    expect(await needs({ 'role.template': 'internal-assistant' })).toBe(true);
    expect(await needs({ 'role.knowledge': 'public,role' })).toBe(true);
    expect(await needs({ 'role.template': 'general-screener' })).toBe(false);
  });
});

describe('answers files written before PANT-3395 set up what they did', { timeout: 120_000 }, () => {
  it('one each: the role answers under its own name and no assistant is stored', async () => {
    const h = setupHome();
    const identity = { brand: 'Example Studio', blurb: 'Design consulting.' };
    expect((await fromFile(h, ['init'], { slug: 'studio', ...identity })).err).toBe('');
    const personal = await fromFile(h, ['receptionist', 'add', 'personal'], {
      ...identity,
      'assistant.mode': 'each',
      'role.template': 'general-screener',
      'role.assistant': 'personal',
      'role.knowledge': 'base',
    });
    expect(personal.err).toBe('');
    expect(await pairings(h)).toEqual({
      studio: { assistant: 'studio', allowed: [], stored: false },
      personal: { assistant: 'personal', allowed: [], stored: false },
    });
    expect((await h.settings('studio')).knowledge).toEqual({ levels: ['public'] });
    expect((await h.settings('personal')).knowledge).toBeUndefined();
  });

  it('one for all roles: every role is paired with the shared assistant', async () => {
    const h = setupHome();
    const identity = { brand: 'Example Studio', blurb: 'Design consulting.', ...SHARED };
    expect((await fromFile(h, ['init'], { slug: 'studio', ...identity })).err).toBe('');
    const personal = await fromFile(h, ['receptionist', 'add', 'personal'], { ...identity, 'role.assistant': 'desk' });
    expect(personal.err).toBe('');
    const { assistants } = await readAssistants(h.home);
    expect(assistants.find((a) => a.slug === 'desk')).toMatchObject({ name: 'Front Desk', derived: false });
    expect(await pairings(h)).toEqual({
      studio: { assistant: 'desk', allowed: [], stored: true },
      personal: { assistant: 'desk', allowed: [], stored: true },
    });
  });

  it('a pairing across the wall is still confirmed at the terminal; --yes and the browser do not take it', async () => {
    const h = setupHome();
    const team = await atTerminal(h, 'team', { 'assistant.1.name': 'Nora', roles: 'internal-assistant' }, true);
    expect(team.err).toBe('');
    const front = {
      brand: 'Front Desk',
      'assistant.mode': 'shared',
      'assistant.slug': 'nora',
      'assistant.name': 'Nora',
      'role.assistant': 'nora',
    };
    // A script with --yes is refused, and nothing is created.
    const scripted = await fromFile(h, ['receptionist', 'add', 'front'], front);
    expect(scripted.code).toBe(1);
    expect(scripted.err).toContain('--yes does not apply (D41)');
    expect((await h.rows()).map((row) => row.slug)).toEqual(['team']);

    // From a browser, it waits as a pending approval; nothing is created.
    const post = await browser(h);
    // Answers that could not work are refused with the reason before a person is asked (PANT-3396).
    const incomplete = await post('receptionist.add', { slug: 'front', ...front });
    expect(incomplete.status).toBe(400);
    expect(JSON.stringify(incomplete.body)).toContain('recording.audio_default has no answer');
    const pending = await post('receptionist.add', { slug: 'front', ...front, 'recording.audio_default': false });
    expect(pending.status).toBe(202);
    expect(JSON.stringify(pending.body)).toContain('pending_approval');
    expect((await h.rows()).map((row) => row.slug)).toEqual(['team']);

    // A person at the terminal sees the warning on the review and confirms it.
    const person = await atTerminal(h, 'front', { 'assistant.1.name': 'Nora' });
    expect(person.err).toBe('');
    expect(person.prompter.shown.join('\n')).toContain(
      'assistant nora would answer both for people outside and for the team',
    );
    expect((await pairings(h)).front).toEqual({ assistant: 'nora', allowed: [], stored: true });
  });

  it('each role made is known to the operator by who answers and what it does (PANT-3519)', async () => {
    const h = setupHome();
    const run = await atTerminal(h, 'studio', { 'assistant.1.name': 'Nora', roles: 'general-screener,sales' }, true);
    expect(run.err).toBe('');
    const names = await readShownNames(h.home, ['studio', 'studio-sales']);
    expect([...names.values()].map((one) => one.name)).toEqual(['Nora, screener', 'Nora, sales']);
  });

  it('two keys that say different things are refused, naming both', async () => {
    const h = setupHome();
    const clash = await fromFile(h, ['init'], {
      slug: 'studio',
      brand: 'Example Studio',
      'role.template': 'sales',
      roles: 'general-screener',
    });
    expect(clash.code).toBe(1);
    expect(clash.err).toContain('role.template and roles are both given and differ');
  });
});
