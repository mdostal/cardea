// S18.20 (s18-private-notes, PANT-3349, D27, D41): the Slack destination of private notes is set and verified
// through operations. Over the API and MCP setting it only creates a pending approval, so no client makes Cardea
// write to somebody in Slack; the code is typed at the terminal, never sent in a request. In the browser
// (PANT-3505, D110) a signed-in person asks and approves each step, and types the code with Approve. Stand-in Slack.
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { withApprovalsStore } from '../../src/control/approvals/store.js';
import { APPROVAL_ROUTE } from '../../src/control/ui/person-route.js';
import { openStore } from '../../src/store/sqlite.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { captureLogger } from '../http/support.js';
import { SAME_ORIGIN, initialised, operatorTokenOf, signIn, uiServer } from '../control/ui/support.js';
import { type MeetingsHome, meetingsHome, person } from '../operations/meetings-home.js';
import { SLUG } from '../support/fake-providers.js';
import { CHANNEL, fakeSlack, GROUP, OPERATOR, OPERATOR_DM } from './fake-slack.js';

let h: MeetingsHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** The code in the message the stand-in Slack was given. */
const codeIn = (text: string | undefined) => /is (\d{6})\./.exec(text ?? '')?.[1] ?? '';

describe('meetings.companion.slack (S18.20)', () => {
  it('sets the DM after a person approves, verifies the code typed at the terminal, and refuses a channel', async () => {
    h = await meetingsHome();
    const slack = fakeSlack();
    h.services.noteSlack = async () => slack;
    const status = async () => (await h?.api('meetings.companion.slack.status', { slug: SLUG }))?.body.data;
    expect(await status()).toEqual({ state: 'none' });

    // Over the API and MCP: a pending approval, and nothing sent.
    const asked = await h.api('meetings.companion.slack.set', { slug: SLUG, destination: OPERATOR });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const viaMcp = await h.mcp.callTool('meetings.companion.slack.set', { slug: SLUG, destination: OPERATOR });
    expect(viaMcp.content[0]?.text).toContain(asked.body.data.pending_approval.id);
    expect(slack.posted).toEqual([]);

    // A channel is refused at the terminal and gets nothing.
    const channel = await h.run(['meetings', 'companion', 'slack', 'set', SLUG, CHANNEL], person);
    expect(channel.exitCode).toBe(1);
    expect(channel.err).toContain('never to a channel');
    expect(slack.posted).toEqual([]);

    // The person approves: the code goes to the DM, and the destination waits for it.
    const approved = await h.run(['approve', asked.body.data.pending_approval.id], person);
    expect(approved.err).toBe('');
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.channel).toBe(OPERATOR_DM);
    expect(await status()).toMatchObject({ state: 'pending', user: OPERATOR });

    // A wrong code changes nothing; the right one, typed at the terminal, verifies the DM.
    const code = codeIn(slack.posted[0]?.text);
    const wrong = await h.run(['meetings', 'companion', 'slack', 'verify', SLUG], {
      ...person,
      askSecret: async () => Secret.of(code === '000000' ? '111111' : '000000'),
    });
    expect(wrong.exitCode).toBe(1);
    expect(await status()).toMatchObject({ state: 'pending' });
    const right = await h.run(['meetings', 'companion', 'slack', 'verify', SLUG], {
      ...person,
      askSecret: async () => Secret.of(code),
    });
    expect(right.exitCode, right.err).toBe(0);
    expect(await status()).toEqual({ state: 'verified', user: OPERATOR, channel: OPERATOR_DM });
    expect(JSON.stringify([right, await status()])).not.toContain(code);

    // Verifying over the API is a pending approval with no code in it.
    const verifyAsked = await h.api('meetings.companion.slack.verify', { slug: SLUG });
    expect(verifyAsked.status).toBe(202);

    // Clearing it leaves notes in the live view only.
    const cleared = await h.run(['meetings', 'companion', 'slack', 'clear', SLUG, '--yes']);
    expect(cleared.exitCode, cleared.err).toBe(0);
    expect(await status()).toEqual({ state: 'none' });
  });
});

describe('meetings.companion.slack in the browser (PANT-3505)', () => {
  const STUDIO = 'studio';
  const poster = (app: FastifyInstance, bearer: string) => async (url: string, payload: object) => {
    const res = await app.inject({
      method: 'POST',
      url,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  /** Six digits that stand alone, so a timestamp never passes for the code. */
  const holds = (text: string, code: string) => new RegExp(`(?<!\\d)${code}(?!\\d)`).test(text);

  it('a signed-in person sets, verifies and clears the DM; a wrong code changes nothing and says so', async () => {
    const home = await initialised();
    const slack = fakeSlack();
    const { log, lines } = captureLogger();
    const app = uiServer(home, { log, services: { ...cliServices(), noteSlack: async () => slack } });
    const { token } = await signIn(app, home);
    const post = poster(app, token);
    const op = (name: string, input: object) => post(`/api/v1/operations/${name}`, input);
    const decide = (id: string, decision: string, keys?: Record<string, string>) =>
      post(APPROVAL_ROUTE, { id, decision, ...(keys === undefined ? {} : { keys }) });
    const status = async () => (await op('meetings.companion.slack.status', { slug: STUDIO })).body.data;
    expect(await status()).toEqual({ state: 'none' });

    // A channel or a group is refused in plain words before anything waits.
    for (const [destination, words] of [
      [CHANNEL, 'never to a channel'],
      [GROUP, 'never to a group'],
    ] as const) {
      const refused = await op('meetings.companion.slack.set', { slug: STUDIO, destination });
      expect(refused.status, JSON.stringify(refused.body)).toBe(400);
      expect(refused.body.error.message).toContain(words);
    }

    // Naming the DM only asks; approving it in the browser sends the code there.
    const asked = await op('meetings.companion.slack.set', { slug: STUDIO, destination: OPERATOR });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const setId = asked.body.data.pending_approval.id as string;
    expect(slack.posted).toEqual([]);
    expect((await decide(setId, 'show')).body).toMatchObject({ terminal_only: false, keys: [] });
    const sent = await decide(setId, 'approve');
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.channel).toBe(OPERATOR_DM);
    expect(slack.posted[0]?.text).toContain('Settings screen');
    expect(await status()).toMatchObject({ state: 'pending', user: OPERATOR });
    const code = codeIn(slack.posted[0]?.text);

    // Verifying asks too; the code is one box typed with Approve.
    const verify = await op('meetings.companion.slack.verify', { slug: STUDIO });
    expect(verify.status, JSON.stringify(verify.body)).toBe(202);
    const verifyId = verify.body.data.pending_approval.id as string;
    const shown = await decide(verifyId, 'show');
    expect(shown.body.terminal_only).toBe(false);
    expect(shown.body.keys).toEqual([expect.objectContaining({ name: 'CODE', required: true })]);
    expect((await decide(verifyId, 'approve')).body.error.message).toBe(
      'Type the six-digit code from Slack first.',
    );

    const wrong = await decide(verifyId, 'approve', { CODE: code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.message).toBe('That is not the code. Nothing changed.');
    expect(await status()).toMatchObject({ state: 'pending', user: OPERATOR });

    const right = await decide(verifyId, 'approve', { CODE: code });
    expect(right.status, JSON.stringify(right.body)).toBe(200);
    expect(await status()).toEqual({ state: 'verified', user: OPERATOR, channel: OPERATOR_DM });

    // The code is in no answer, log line, audit row or kept approval.
    const system = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    const registry = await openSystemStore(home);
    const stores = new ReceptionistStores(home, registry);
    try {
      const store = await stores.get(STUDIO as Slug);
      const audit = JSON.stringify([
        await store.all('select * from audit_log'),
        await system.all('select * from system_audit'),
        await withApprovalsStore(home, (approvals) => approvals.get(verifyId)),
      ]);
      expect(audit).toContain('meetings.companion.slack.verify');
      expect(holds(audit, code)).toBe(false);
    } finally {
      await stores.closeAll();
      await registry.close();
      await system.close();
    }
    expect(holds(JSON.stringify([right.body, wrong.body, lines]), code)).toBe(false);

    // Clearing only narrows where notes go: the browser confirms it and it is done.
    const clear = await op('meetings.companion.slack.clear', { slug: STUDIO });
    expect(clear.status, JSON.stringify(clear.body)).toBe(409);
    const cleared = await op('meetings.companion.slack.clear', { slug: STUDIO, confirm: clear.body.error.confirm });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(await status()).toEqual({ state: 'none' });
  });

  it('over the operator token setting and verifying still only wait for a person', async () => {
    const home = await initialised();
    const slack = fakeSlack();
    const app = uiServer(home, { services: { ...cliServices(), noteSlack: async () => slack } });
    const post = poster(app, operatorTokenOf(home));
    for (const [name, input] of [
      ['meetings.companion.slack.set', { slug: STUDIO, destination: OPERATOR }],
      ['meetings.companion.slack.verify', { slug: STUDIO }],
    ] as const) {
      const asked = await post(`/api/v1/operations/${name}`, input);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    }
    expect(slack.posted).toEqual([]);
  });
});
