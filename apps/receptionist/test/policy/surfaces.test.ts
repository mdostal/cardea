// S13.5 (PANT-2938, D27, D41, D10): `policy.import` and `policy.show` are on the CLI, the operator API and
// MCP with no exclusion. An import over MCP or the API is only a pending approval: nothing changes until a
// person approves it at the terminal, and then exactly the text that was sent is imported. At the terminal
// the import asks for a confirmation and reads the operator's own file.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { channelsHome } from '../channels/harness.js';
import { onCleanup } from '../store/fixtures.js';
import { CLIENTS_LINK, exampleYaml, INSIDERS_LINK, OUTSIDERS_LINK, TIER_LEVELS } from './support.js';

async function home() {
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const sys = await openSystemStore(h.home);
  try {
    await sys.setInstallSetting('knowledge_levels', JSON.stringify(TIER_LEVELS), { surface: 'cli' });
  } finally {
    await sys.close();
  }
  const show = async () => {
    const res = await h.api('policy.show', { slug: 'studio' });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };
  return { h, show };
}

describe('S13.5 policy operations', () => {
  it('an import over MCP is a pending approval, and nothing changes until the terminal approves it', async () => {
    const { h, show } = await home();
    const yaml = exampleYaml();
    const asked = JSON.parse(
      (await h.mcp.callTool('policy.import', { slug: 'studio', yaml })).content[0]?.text ?? '{}',
    );
    const { id } = asked.data.pending_approval;
    const [pending] = await h.approvals.list();
    expect(pending).toMatchObject({ id, operation: 'policy.import' });
    // The approval shows what changes, but never a booking page.
    expect(pending?.summary).toContain('time zone America/Chicago');
    expect(pending?.summary).not.toContain('example.com');
    expect(await show()).toMatchObject({ imported: false, policy: null });

    // The same over the API: 202, still nothing stored.
    const viaApi = await h.api('policy.import', { slug: 'studio', yaml });
    expect(viaApi.statusCode).toBe(202);
    expect(await show()).toMatchObject({ imported: false });

    const approved = await h.approvals.approve(id, 'operator');
    expect(approved.ok).toBe(true);
    const shown = await show();
    expect(shown).toMatchObject({ imported: true, policy: { time_zone: 'America/Chicago', segment_minutes: 60 } });
    expect(shown.policy.tiers.map((t: { tier: string; levels: string[] }) => [t.tier, t.levels])).toEqual([
      ['outsiders', ['public']],
      ['clients', ['client']],
      ['insiders', ['insider']],
    ]);
    // Pages are the operator's own text: they go out marked as untrusted data, never as plain fields.
    const raw = JSON.stringify(shown);
    for (const link of [OUTSIDERS_LINK, CLIENTS_LINK, INSIDERS_LINK]) expect(raw).not.toContain(link);
    expect(JSON.stringify((await h.api('policy.show', { slug: 'studio' })).json())).toContain(INSIDERS_LINK);
  });

  it('at the terminal the import reads the file, asks, and refuses a level the install does not have', async () => {
    const { h, show } = await home();
    const file = join(dirname(h.home), 'my-policy.yaml');
    writeFileSync(file, exampleYaml());
    const done = await h.run(['policy', 'import', 'studio', '--file', file], h.person);
    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    expect(await show()).toMatchObject({ imported: true });

    // A person who says no changes nothing.
    writeFileSync(file, exampleYaml().replace('America/Chicago', 'Europe/Lisbon'));
    const no = await h.run(['policy', 'import', 'studio', '--file', file], { ...h.person, confirm: async () => false });
    expect(no.code).not.toBe(0);
    expect((await show()).policy.time_zone).toBe('America/Chicago');

    writeFileSync(file, exampleYaml().replace('levels: [insider]', 'levels: [board]'));
    const unknown = await h.run(['policy', 'import', 'studio', '--file', file], h.person);
    expect(unknown.code).not.toBe(0);
    expect(unknown.err).toContain('unknown knowledge level(s) board');

    writeFileSync(file, exampleYaml().replace('https://example.com/book/clients', 'http://example.com/book/clients'));
    const insecure = await h.run(['policy', 'import', 'studio', '--file', file], h.person);
    expect(insecure.code).not.toBe(0);
    expect(insecure.err).toContain('booking_tiers.clients.link');
    expect((await show()).policy.time_zone).toBe('America/Chicago');
  });

  it('each receptionist has its own policy', async () => {
    const { h } = await home();
    await h.add('desk');
    const file = join(dirname(h.home), 'p.yaml');
    writeFileSync(file, exampleYaml());
    expect((await h.run(['policy', 'import', 'studio', '--file', file], h.person)).code).toBe(0);
    expect((await h.api('policy.show', { slug: 'desk' })).json().data).toMatchObject({ imported: false });
  });

  it('both operations are on every surface, with no exclusion, and import is approval-required', () => {
    for (const name of ['policy.import', 'policy.show']) {
      expect(operations.get(name)?.surfaces, name).toEqual({ cli: true, api: true, mcp: true });
    }
    expect(operations.get('policy.import')).toMatchObject({
      class: 'approval_required',
      mutates: true,
      scopes: ['admin'],
      confirm: { scriptable: false },
    });
    expect(operations.get('policy.show')).toMatchObject({ mutates: false, scopes: ['read'] });
    const excused = [...EXCLUSIONS.map(({ name }) => name), ...COMMAND_EXCLUSIONS.map(({ command }) => command)];
    expect(excused.filter((name) => String(name).startsWith('policy'))).toEqual([]);
  });
});
