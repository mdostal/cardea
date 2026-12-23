// PR #460 review, findings 2 and 6 (PANT-3316, D41): a change of the improvement loop to text callers hear waits for
// a person at the terminal, and that person sees the text itself, what is stored now and what it would become.
// - Accepting a style note over the API or MCP only creates a pending approval; a script cannot accept it.
// - `calls.improve.apply` sent by an API or MCP client is marked NOT TESTED; only the loop's own request says tested.
// Invented wording only.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { coreServices } from '../../src/core/init.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { acceptNeedsAPerson } from '../../src/settings/improve.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome, snapshot } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';

const NOTE = 'Say the next step before asking anything.';
const PURPOSE = 'Book a short design call.';
const wrongCode = { isTerminal: true, ask: async () => 'NOPE00' };
const rightCode = {
  isTerminal: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
};

async function surfaces() {
  const h = await settingsHome();
  const services = { ...coreServices, ...h.service } as never;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services, approvals }),
  });
  await app.ready();
  const mcp = createMcpServer(operations, { home: h.home, services, approvals }, { scope: 'full' });
  onCleanup(async () => {
    await mcp.close();
    await app.close();
  });
  const history = await coreServices.improveHistory?.(h.home, slug('studio'), { actor: 'system', via: 'cli' });
  if (history === undefined) throw new Error('no improve history');
  const api = (operation: string, payload: object) =>
    app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload });
  return { h, mcp, history, api };
}

describe('PR #460 review: the improvement loop at the terminal', () => {
  it('finding 6: only the question order is accepted without a person; text callers hear needs one', () => {
    expect(acceptNeedsAPerson('improve.style_notes')).toBe(true);
    expect(acceptNeedsAPerson('improve.knowledge_drafts')).toBe(true);
    expect(acceptNeedsAPerson('persona.examples')).toBe(true);
    expect(acceptNeedsAPerson('improve.question_order')).toBe(false);
  });

  it('finding 6: a style note accepted over the API or MCP waits for the terminal, which shows its text', async () => {
    const { h, mcp, history, api } = await surfaces();
    const proposal = await history.proposals.add({
      receptionistSlug: 'studio',
      change: {
        key: 'improve.style_notes',
        kind: 'style_notes',
        before: undefined,
        after: [NOTE],
        why: 'The caller lost track of what came next.',
        area: 'moving_on',
        from: 48,
        to: 71,
      },
    });
    const before = await snapshot(h);

    const viaApi = await api('calls.improve.accept', { slug: 'studio', proposal });
    expect(viaApi.statusCode, viaApi.body).toBe(202);
    const id = viaApi.json().data.pending_approval.id as string;
    const viaMcp = await mcp.callTool('calls.improve.accept', { slug: 'studio', proposal });
    expect(JSON.parse(viaMcp.content[0]?.text ?? '{}')).toMatchObject({
      data: { pending_approval: { id: expect.any(String) } },
    });
    const scripted = await h.run(['calls', 'improve-accept', proposal, '--slug', 'studio', '--yes']);
    expect(scripted.code).toBe(1);
    expect(await snapshot(h)).toEqual(before);
    expect(await history.read()).toEqual({});

    // The person sees the note itself before agreeing; a wrong code changes nothing.
    const shown = await h.run(['approve', id], wrongCode);
    expect(shown.code).toBe(1);
    expect(shown.out).toContain("Tested by this install's improvement loop (moving_on 48 to 71).");
    expect(shown.out).toContain(`--- improve.style_notes\n  now:     (not set)\n  becomes: ${JSON.stringify([NOTE])}`);
    expect(await history.read()).toEqual({});

    const approved = await h.run(['approve', id], rightCode);
    expect(approved.err).toBe('');
    expect(await history.read()).toEqual({ 'improve.style_notes': [NOTE] });
  });

  it('finding 2: an apply an API client sent is NOT TESTED, and the terminal shows the old and new text', async () => {
    const { h, history, api } = await surfaces();
    const was = (await history.read())['persona.purpose'];
    const pending = await api('calls.improve.apply', {
      slug: 'studio',
      changes: [{ key: 'persona.purpose', after: PURPOSE }],
    });
    expect(pending.statusCode, pending.body).toBe(202);
    const approval = pending.json().data.pending_approval as { id: string; summary: string };
    expect(approval.summary).toMatch(/^NOT TESTED by this install/);
    // The summary reaches API clients, so it names keys and never the sent text.
    expect(approval.summary).not.toContain(PURPOSE);

    const shown = await h.run(['approve', approval.id], wrongCode);
    expect(shown.code).toBe(1);
    expect(shown.out).toMatch(/Change: +NOT TESTED by this install/);
    expect(shown.out).toContain(
      `--- persona.purpose\n  now:     ${was === undefined ? '(not set)' : JSON.stringify(was)}\n  becomes: ${JSON.stringify(PURPOSE)}`,
    );
    expect((await history.read())['persona.purpose']).toEqual(was);
  });
});
