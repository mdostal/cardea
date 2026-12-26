// PANT-3553: a receptionist made by an older version has none of the answering switches on. Switching answering on,
// from the Settings card in a signed-in browser, is one pending approval that names each change, and once the person
// approves it every switch is on (D41, D110). Switching off sets may_respond false only. Invented text only.
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import type { HomePath } from '../../src/store/slug.js';
import { cardea } from '../cli/helpers.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { slug } from '../store/fixtures.js';

const poster = (app: FastifyInstance, bearer: string) => (path: string, payload: object) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/${path}`,
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
    payload,
  });

type Rules = { answering: boolean; level: string; may_respond: boolean; answers: { sources: string[] } | null };
const rules = async (home: HomePath): Promise<Rules> =>
  JSON.parse((await cardea({ CARDEA_HOME: home }, 'settings', 'rules', 'show', 'studio', '--json')).out) as Rules;

async function olderReceptionist(type: 'full' | 'as made' = 'full') {
  const home = await initialised();
  if (type === 'full') {
    const by = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
    expect(await cliServices().setSetting(home, { slug: slug('studio'), key: 'type', value: type }, by)).toMatchObject({
      ok: true,
    });
  }
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  return { home, app, post: poster(app, token) };
}

describe('switching answering on from Settings (PANT-3553)', () => {
  it('is one approval that names each switch it turns on, and then it answers', async () => {
    const { home, post } = await olderReceptionist();
    expect(await rules(home)).toMatchObject({ answering: false, level: 'basic', may_respond: false, answers: null });

    const asked = await post('operations/settings.answering', { slug: 'studio', state: 'on' });
    expect(asked.statusCode, asked.body).toBe(202);
    const id = asked.json().data.pending_approval.id as string;
    expect((await rules(home)).answering).toBe(false);

    const shown = (await post('ui/approval', { id, decision: 'show' })).json();
    expect(shown).toMatchObject({ terminal_only: false });
    expect(shown.summary).toContain('Switch on answering for studio');
    expect(shown.summary).toContain('answer rules: answers from public FAQs, offers and info');
    expect(shown.summary).toContain('level: basic to responding');
    expect(shown.summary).toContain('may respond: off to on');

    const approved = await post('ui/approval', { id, decision: 'approve' });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await rules(home)).toMatchObject({
      answering: true,
      level: 'responding',
      may_respond: true,
      answers: { sources: ['faq', 'offer', 'info'] },
    });
    // Settings says so too, which is what the card reads.
    const view = await post('operations/settings.show', { slug: 'studio' });
    expect(view.json().data.answering).toBe(true);
  });

  it('names only what is still off, and switching off leaves the rest alone', async () => {
    const { home, post } = await olderReceptionist();
    const by = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
    const key = 'response_rules.may_respond';
    expect(await cliServices().setSetting(home, { slug: slug('studio'), key, value: 'true' }, by)).toMatchObject({
      ok: true,
    });
    const asked = await post('operations/settings.answering', { slug: 'studio', state: 'on' });
    const id = asked.json().data.pending_approval.id as string;
    const { summary } = (await post('ui/approval', { id, decision: 'show' })).json();
    expect(summary).toContain('2 settings');
    expect(summary).not.toContain('may respond');
    expect((await post('ui/approval', { id, decision: 'approve' })).statusCode).toBe(200);
    expect((await rules(home)).answering).toBe(true);

    const off = await cardea({ CARDEA_HOME: home }, 'settings', 'answering', 'studio', 'off', '--yes', '--json');
    expect(off.exitCode, off.err).toBe(0);
    expect(JSON.parse(off.out)).toMatchObject({ answering: false, changed: ['may respond: on to off'] });
    expect(await rules(home)).toMatchObject({ answering: false, level: 'responding', may_respond: false });
  });

  it('is refused before it is asked for a receptionist that cannot answer', async () => {
    const { home, app } = await olderReceptionist('as made');
    const asked = await poster(app, operatorTokenOf(home))('operations/settings.answering', {
      slug: 'studio',
      state: 'on',
    });
    expect(asked.statusCode, asked.body).toBe(400);
    expect(asked.json().error.message).toMatch(/cannot answer questions from knowledge/);
    expect((await rules(home)).answering).toBe(false);
  });

  it('cannot be switched on with --yes: it needs a person at the terminal', async () => {
    const { home } = await olderReceptionist();
    const run = await cardea({ CARDEA_HOME: home }, 'settings', 'answering', 'studio', 'on', '--yes');
    expect(run.exitCode).not.toBe(0);
    expect((await rules(home)).answering).toBe(false);
  });
});
