import { expect, it } from 'vitest';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { slug } from '../store/fixtures.js';
import { fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

it('only a person promotes an earned pair and a remote writer can demote immediately', async ({ onTestFinished }) => {
  const h = fakeInstall();
  onTestFinished(() => h.close());
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
  const file = await openReceptionistFile(h.home, slug(SLUG));
  try {
    await file.store.run(
      "INSERT INTO reply_trust(route,kind,approved,clean) VALUES('request_context_first','text',5,5)",
    );
  } finally {
    await file.close();
  }
  const deps = { home: h.home, services: h.services };
  const approvals = createTerminalApprovals({ ...deps, ops: operations });
  const mcp = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
  onTestFinished(() => mcp.close());
  const input = { slug: SLUG, route: 'request_context_first', kind: 'text' };
  const status = async () => (await h.run(['trust', 'list', SLUG, '--json'])).out;
  expect(
    (await h.run(['trust', 'promote', SLUG, input.route, input.kind, '--yes'], { isTerminal: false })).exitCode,
  ).not.toBe(0);
  expect((await mcp.callTool('trust.promote', input)).content[0]?.text).toContain('pending_approval');
  expect(await status()).toMatch(/promoted\W+false/);
  const [pending] = await approvals.list();
  if (!pending) throw new Error('Expected terminal approval');
  expect(await approvals.approve(pending.id, 'operator')).toMatchObject({ ok: true });
  expect(await status()).toMatch(/promoted\W+true/);
  expect((await mcp.callTool('trust.demote', input)).isError).toBeFalsy();
  expect(await status()).toMatch(/promoted\W+false/);
  expect((await h.run(['inbound', 'report', SLUG, '--json'])).out).toContain('/ui/inbox');
});
