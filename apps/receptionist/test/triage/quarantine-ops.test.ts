// PANT-2942 (S13.7, D27, D41): `quarantine.list|show|release` on the CLI, the operator API and MCP.
// Sender text comes back marked untrusted; release is protected: an API or MCP call only creates a
// pending approval, and the message stays quarantined until a person approves it at the terminal.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operationOf } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { createTriage, getQuarantined, triageMessage } from '../../src/triage/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { slug } from '../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { ESTABLISHED, FREE_MAIL, fakeDomains, partnerOnFreeMail } from './fixtures.js';

const OPS = ['quarantine.add', 'quarantine.list', 'quarantine.release', 'quarantine.show'] as const;
let h: FakeInstall;
const studio = slug(SLUG);

beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

async function quarantineOne(): Promise<string> {
  const file = await openReceptionistFile(h.home, studio);
  try {
    const triage = createTriage({ domains: fakeDomains(ESTABLISHED), freeMailDomains: [FREE_MAIL] });
    const session = {
      scopeId: 'rcpt',
      sessionId: 'sess-1',
      channel: { id: 'channel.gmail', kind: 'message' as const },
    };
    const out = await triageMessage({ triage, store: file.store, session }, partnerOnFreeMail());
    if (!out.quarantineId) throw new Error('not quarantined');
    return out.quarantineId;
  } finally {
    await file.close();
  }
}

async function stateOf(id: string) {
  const file = await openReceptionistFile(h.home, studio);
  try {
    return (await getQuarantined(file.store, id))?.state;
  } finally {
    await file.close();
  }
}

describe('quarantine operations', () => {
  it('are on every surface with nothing excluded, and only release is protected', () => {
    for (const name of OPS) expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    expect(operations.get('quarantine.release')).toMatchObject({
      class: 'approval_required',
      mutates: true,
      scopes: ['admin'],
      confirm: { scriptable: false },
    });
    for (const name of ['quarantine.list', 'quarantine.show']) {
      expect(operations.get(name)).toMatchObject({ mutates: false, scopes: ['read_sensitive'] });
    }
    const program = createProgram({
      registry: operations,
      services: {} as never,
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const quarantine = program.commands.find((c) => c.name() === 'quarantine');
    expect(quarantine?.commands.map((c) => [c.name(), operationOf(c)]).sort()).toEqual(
      OPS.map((name) => [name.slice('quarantine.'.length), name]),
    );
    expect(EXCLUSIONS.filter((e) => e.name.startsWith('quarantine.'))).toEqual([]);
    expect(COMMAND_EXCLUSIONS.filter((e) => e.command.startsWith('quarantine'))).toEqual([]);
  });

  it('list and show on the CLI print the entry with sender text quoted as untrusted', async () => {
    const id = await quarantineOne();
    const list = await h.run(['quarantine', 'list', SLUG]);
    expect(list.err).toBe('');
    expect(list.out).toContain(id);
    expect(list.out).toContain('impersonation');
    const show = await h.run(['quarantine', 'show', SLUG, id]);
    expect(show.err).toBe('');
    expect(show.out).toContain('Northbridge Partners');
    expect((await h.run(['quarantine', 'show', SLUG, 'qrn_missing'])).err).toContain('no such quarantined message');
  });

  it('API and MCP return sender text in the untrusted envelope; release waits for a person', async () => {
    const id = await quarantineOne();
    const deps = { home: h.home, services: h.services };
    const approvals = createTerminalApprovals({ ...deps, ops: operations });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { ...deps, approvals }),
    });
    await app.ready();
    const mcp = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
    try {
      const api = (operation: string, payload: Record<string, unknown>) =>
        app.inject({ method: 'POST', url: `/api/v1/operations/${operation}`, headers: bearer(TOKEN), payload });

      const shown = await api('quarantine.show', { slug: SLUG, id });
      expect(shown.statusCode).toBe(200);
      const body = shown.json() as { data: unknown; untrusted: unknown };
      expect(JSON.stringify(body.data)).not.toContain('Northbridge Partners');
      expect(JSON.stringify(body.untrusted)).toContain('Northbridge Partners');

      const viaApi = await api('quarantine.release', { slug: SLUG, id });
      expect(viaApi.statusCode).toBe(202);
      const viaMcp = await mcp.callTool('quarantine.release', { slug: SLUG, id });
      expect(viaMcp.content[0]?.text).toContain('pending_approval');
      expect(await stateOf(id)).toBe('quarantined');

      const [pending] = await approvals.list();
      if (!pending) throw new Error('Expected a pending release');
      expect(pending.operation).toBe('quarantine.release');
      expect((await approvals.approve(pending.id, 'operator')).ok).toBe(true);
      expect(await stateOf(id)).toBe('released');
    } finally {
      await mcp.close();
      await app.close();
    }
  });

  it('on the CLI, release needs a person at the terminal, not --yes', async () => {
    const id = await quarantineOne();
    const scripted = await h.run(['quarantine', 'release', SLUG, id, '--yes'], { isTerminal: false });
    expect(scripted.exitCode).not.toBe(0);
    expect(await stateOf(id)).toBe('quarantined');
    const person = await h.run(['quarantine', 'release', SLUG, id], {
      confirm: true,
      isTerminal: true,
      ask: async (q: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(q)?.[1] ?? 'yes',
    });
    expect(person.err).toBe('');
    expect(await stateOf(id)).toBe('released');
  });
});
