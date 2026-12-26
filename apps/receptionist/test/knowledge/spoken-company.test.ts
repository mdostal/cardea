// PANT-3545: an operator API request waits for a signed-in person to approve the public
// entry and enable answering (D41, D110). Invented text only.
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { createAnswersProvider, knowledgeText } from '../../src/answers/provider.js';
import { cliServices } from '../../src/cli/services.js';
import { publicKnowledgeFor } from '../../src/knowledge/public-knowledge.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { HomePath } from '../../src/store/slug.js';
import { cardea } from '../cli/helpers.js';
import { initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { slug } from '../store/fixtures.js';
import { APPROVED, knowledgeHome } from './ops-support.js';

const SAID = 'Example Studio designs signs and labels for small shops.';
const ASKED = { slug: 'studio', kind: 'info', title: 'What we do', body: SAID, public: true, answering: true };

const poster = (app: FastifyInstance, bearer: string) => (path: string, payload: object) =>
  app.inject({
    method: 'POST',
    url: `/api/v1/${path}`,
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
    payload,
  });

describe('knowledge.add --answering', () => {
  it('needs a public entry, and asks about answering in the same approval', async () => {
    const h = await knowledgeHome();
    await expect(h.invoke('knowledge.add', { ...ASKED, public: false }, APPROVED)).rejects.toThrow(/--public/);
    await expect(h.invoke('knowledge.add', { ...ASKED, level: 'staff' }, APPROVED)).rejects.toThrow(/--level/);
    const run = await h.run(['knowledge', 'add', 'studio', '--kind', 'info', '--title', 'What we do', '--body', SAID]);
    expect(run.code).toBe(0);
    expect(await h.publicIds()).toEqual([]);
  });
});

/** An operator client and a signed-in approver; `full` makes it a receptionist that can answer. */
async function approvalFixture(type?: 'full') {
  const home = await initialised();
  if (type) {
    const by = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
    const set = await cliServices().setSetting(home, { slug: slug('studio'), key: 'type', value: type }, by);
    expect(set).toMatchObject({ ok: true });
  }
  const app = uiServer(home);
  const { token } = await signIn(app, home);
  const post = poster(app, token);
  const listed = async () =>
    (
      JSON.parse((await cardea({ CARDEA_HOME: home }, 'knowledge', 'list', 'studio', '--json')).out) as {
        entries: { id: string; public: boolean }[];
      }
    ).entries;
  const request = () => poster(app, operatorTokenOf(home))('operations/knowledge.add', ASKED);
  return { home, post, request, listed };
}

const answering = async (home: HomePath) =>
  (
    JSON.parse((await cardea({ CARDEA_HOME: home }, 'settings', 'rules', 'show', 'studio', '--json')).out) as {
      answering: boolean;
    }
  ).answering;

describe('company knowledge requested through the operator API', () => {
  it('waits for the person, then is public and answering is on', async () => {
    const { home, post, request, listed } = await approvalFixture('full');
    expect(await listed()).toEqual([]);

    const asked = await request();
    expect(asked.statusCode, asked.body).toBe(202);
    const id = asked.json().data.pending_approval.id as string;
    expect(await listed()).toEqual([]);
    expect(await answering(home)).toBe(false);

    // The person reads the exact text a caller could hear, and that answering switches on.
    const shown = (await post('ui/approval', { id, decision: 'show' })).json();
    expect(shown).toMatchObject({ terminal_only: false });
    expect(shown.summary).toContain(SAID);
    expect(shown.summary).toContain('Switch on answering for studio');

    const approved = await post('ui/approval', { id, decision: 'approve' });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await listed()).toMatchObject([{ id: 'what-we-do', public: true }]);
    // What a caller could hear is the text the person said, word for word.
    const file = await openReceptionistFile(home, slug('studio'));
    try {
      expect((await publicKnowledgeFor(file.store).list()).map(({ title, body }) => [title, body])).toEqual([
        ['What we do', SAID],
      ]);
      // The next call: a caller (not practice) asks, and the entry reaches the model as data.
      const answers = createAnswersProvider({
        publicKnowledge: publicKnowledgeFor(file.store),
        settings: async () => (await readSettings(file.store)).document,
      });
      const asks = { parts: [{ type: 'text', text: 'What does the studio do?', origin: 'party' }] } as never;
      expect((await answers.atStart()).answering).toBeDefined();
      const given = (await answers.context(asks)).map((part) => (part.type === 'text' ? part.text : ''));
      expect(given).toEqual([knowledgeText({ title: 'What we do', body: SAID })]);
    } finally {
      await file.close();
    }
    expect(await answering(home)).toBe(true);
  });

  it('is refused in plain words for a receptionist that cannot answer, and nothing is stored', async () => {
    const { home, post, request, listed } = await approvalFixture();
    const asked = await request();
    const id = asked.json().data.pending_approval.id as string;
    const approved = await post('ui/approval', { id, decision: 'approve' });
    expect(approved.statusCode).toBe(400);
    expect(approved.json().error.message).toMatch(/cannot answer questions from knowledge; change the type first/);
    expect(await listed()).toEqual([]);
    expect(await answering(home)).toBe(false);
  });
});
