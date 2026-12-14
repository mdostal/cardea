// C4.96: the table of channels plan 4.9 on the running service. Whatever widens who can reach or read the
// receptionist waits for a person at the terminal, also when the caller sends the exact confirmation; what
// narrows it runs once it is confirmed. The table is read from the plan, so a row added there fails here.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import {
  A2A,
  type ChannelsInstall,
  channelsInstall,
  DISCORD,
  SLACK,
  SLUG,
  slackAccount,
  TELEGRAM,
  telegramAccount,
} from './channels-rig.js';

const PHONE_NUMBER = '+12025550147';
const PLAN = new URL('../../../../.pHive/epics/cardea-s3-channels/docs/channels-plan.md', import.meta.url);

/** The plan's names for what was built under another one (`contacts.link` names a person's details). */
const BUILT_AS: Readonly<Record<string, string>> = {
  'contacts.link': 'contacts.identities.link',
  'contacts.unlink': 'contacts.identities.unlink',
};

interface Change {
  /** As the plan's table names it. */
  row: string;
  operation: string;
  input: Record<string, unknown>;
}

let c: ChannelsInstall | undefined;
let mcp: ReturnType<typeof createMcpServer> | undefined;
afterEach(async () => {
  await mcp?.close();
  await c?.close();
  c = undefined;
});

describe('who may change who is let in (C4.96)', () => {
  it('widening waits for a person on every surface', async () => {
    c = await channelsInstall();
    const { h, api } = c;
    mcp = createMcpServer(operations, { home: h.home, services: h.services }, { scope: 'full' });
    const tool = mcp;
    for (const id of [SLACK, TELEGRAM, A2A]) await c.connect(id);
    await c.serveGuests(TELEGRAM);
    const peer = await c.peer();
    const linked = telegramAccount();
    const identity = { slug: SLUG, phone: PHONE_NUMBER, channel: TELEGRAM, external_id: linked.externalId };
    const asked = await api('contacts.identities.link', identity);
    await c.must(['approve', asked.body.data.pending_approval.id]);

    const widening: Change[] = [
      { row: 'channels.connect', operation: 'channels.connect', input: { adapter: DISCORD } },
      { row: 'channels.audience', operation: 'channels.audience', input: { adapter: SLACK, audience: 'guests' } },
      {
        row: 'contacts.link',
        operation: 'contacts.identities.link',
        input: { phone: PHONE_NUMBER, channel: SLACK, external_id: slackAccount().externalId },
      },
      {
        row: 'identity.self_pairing',
        operation: 'settings.set',
        input: { key: 'identity.self_pairing', value: 'true' },
      },
      { row: 'a2a.peers.add', operation: 'a2a.peers.add', input: { label: 'Another agent' } },
      { row: 'a2a.peers.rotate', operation: 'a2a.peers.rotate', input: { peer: peer.id } },
      {
        row: 'notices.include_summary',
        operation: 'settings.set',
        input: { key: 'notices.include_summary', value: 'true' },
      },
    ];
    // Every row of the plan, and the one that exists only at a terminal.
    const section = readFileSync(PLAN, 'utf8').split('\n### 4.9 ')[1]?.split('\n### ')[0] ?? '';
    const planned = section
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`([^`]+)`/g)].map(([, name]) => name))
      .filter((name) => name !== 'guests');
    expect(planned.sort()).toEqual([...widening.map(({ row }) => row), 'cardea a2a peers token'].sort());

    const stored = async () => [
      await c?.listed(),
      (await api('a2a.peers.list', { slug: SLUG })).body,
      await c?.links(),
      (await api('settings.show', { slug: SLUG })).body,
    ];
    const before = JSON.stringify(await stored());
    for (const { operation, input } of widening) {
      const full = { slug: SLUG, ...input };
      const confirm = operations.get(operation)?.confirm?.describe(full as never);
      expect(confirm, operation).toBeTruthy();
      const first = await api(operation, full);
      expect(first.status, operation).toBe(202);
      expect(Object.keys(first.body.data)).toEqual(['pending_approval']);
      const { id } = first.body.data.pending_approval;
      const overMcp = await tool.callTool(operation, full);
      expect(JSON.parse(overMcp.content[0]?.text ?? '{}').data.pending_approval.id, operation).toBe(id);
      // The exact words of the confirmation buy nothing: refused, or the same pending approval.
      const worded = { ...full, confirm };
      const again = await api(operation, worded);
      if (operations.get(operation)?.class === 'approval_required') expect(again.status, operation).toBe(400);
      else expect(again.body.data.pending_approval.id, operation).toBe(id);
      const overMcpAgain = await tool.callTool(operation, worded);
      expect(JSON.parse(overMcpAgain.content[0]?.text ?? '{}').data.pending_approval.id, operation).toBe(id);
    }
    expect(JSON.stringify(await stored())).toBe(before);
    const pending = (await api('approvals.list', {})).body.data.approvals as { operation: string }[];
    expect(pending.map(({ operation }) => operation).sort()).toEqual(widening.map((one) => one.operation).sort());

    // Narrowing: asks once, and runs with the exact words. Half of them over each surface.
    const account = (await c.links())[0]?.aliasId;
    const narrowing: Change[] = [
      {
        row: 'channels.audience',
        operation: 'channels.audience',
        input: { adapter: TELEGRAM, audience: 'operator_only' },
      },
      { row: 'contacts.unlink', operation: 'contacts.identities.unlink', input: { account } },
      { row: 'a2a.peers.remove', operation: 'a2a.peers.remove', input: { peer: peer.id } },
      { row: 'channels.disconnect', operation: 'channels.disconnect', input: { adapter: SLACK } },
    ];
    for (const [n, { operation, input }] of narrowing.entries()) {
      const full = { slug: SLUG, ...input };
      const refused = await api(operation, full);
      expect([refused.status, refused.body.error?.code], operation).toEqual([409, 'confirm_required']);
      expect((await tool.callTool(operation, full)).isError, operation).toBe(true);
      const confirm = operations.get(operation)?.confirm?.describe(full as never);
      if (n % 2 === 0) expect((await api(operation, { ...full, confirm })).status, operation).toBe(200);
      else expect((await tool.callTool(operation, { ...full, confirm })).isError, operation).toBeFalsy();
    }
    expect((await c.listed()).map(({ adapter, audience }) => [adapter, audience])).toEqual([
      [TELEGRAM, 'operator_only'],
      [A2A, 'operator_only'],
    ]);
    expect(await c.links()).toEqual([]);
    expect((await c.rpc(peer.token, 'message/send', {})).status).toBe(401);
    expect((await api('approvals.list', {})).body.data.approvals).toHaveLength(widening.length);

    // Nothing of this epic is kept off a surface but the command that prints a token.
    const ours = [...widening, ...narrowing].map((one) => BUILT_AS[one.row] ?? one.row);
    const prefixes = ['channels.', 'contacts.identities.', 'a2a.'];
    expect(ours.filter((name) => operations.get(name) === undefined)).toEqual([
      'identity.self_pairing',
      'notices.include_summary',
    ]);
    for (const op of operations.operations.filter(({ name }) => prefixes.some((one) => name.startsWith(one)))) {
      expect(op.surfaces, op.name).toEqual({ cli: true, api: true, mcp: true });
    }
    expect(EXCLUSIONS.filter(({ name }) => prefixes.some((one) => name.startsWith(one)))).toEqual([]);
    expect(
      COMMAND_EXCLUSIONS.map(({ command }) => command).filter((one) => /^(a2a|channels|contacts) /.test(one)),
    ).toEqual(['a2a peers token']);
  });
});
