// C4.59: the three contact identity operations are on every surface in the classes of channels plan
// 4.9, with nothing excluded, and turning pairing on waits for a person. `contacts.link` of the plan is
// `contacts.identities.link` here: that name belongs to the relations between people and organizations.
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { operationOf } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { channelsHome } from '../channels/harness.js';
import { onCleanup } from '../store/fixtures.js';

const PREFIX = 'contacts.identities.';
const OPS = [`${PREFIX}link`, `${PREFIX}list`, `${PREFIX}unlink`] as const;

describe('C4.59 contact identity operations', () => {
  it('contact link operations on every surface', async () => {
    const h = await channelsHome();
    onCleanup(() => h.close());
    const readOnly = createMcpServer(operations, { home: h.home, services: h.services() });
    onCleanup(() => readOnly.close());
    const named = (server: { operations: readonly { name: string }[] }) =>
      server.operations.map((op) => op.name).filter((name) => name.startsWith(PREFIX));

    expect(named(h.mcp).sort()).toEqual([...OPS]);
    expect(named(readOnly)).toEqual([`${PREFIX}list`]);
    for (const name of OPS) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
      expect((await h.api(name, {})).statusCode, name).toBe(400);
    }

    const program = createProgram({
      registry: operations,
      services: {} as never,
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const contacts = program.commands.find((command) => command.name() === 'contacts');
    const identities = contacts?.commands.find((command) => command.name() === 'identities');
    expect(identities?.commands.map((command) => [command.name(), operationOf(command)]).sort()).toEqual(
      OPS.map((name) => [name.slice(PREFIX.length), name]),
    );

    const [link, list, unlink] = OPS.map((name) => operations.get(name));
    expect(link).toMatchObject({ class: 'approval_required', mutates: true, scopes: ['admin'] });
    expect(link?.confirm).toMatchObject({ scriptable: false });
    expect(list).toMatchObject({ mutates: false, scopes: ['read'] });
    expect(list?.confirm).toBeUndefined();
    expect(unlink).toMatchObject({ mutates: true, scopes: ['admin'], confirm: { scriptable: true } });
    expect(unlink?.class).toBeUndefined();

    const turnOn = { slug: 'studio', key: 'identity.self_pairing', value: 'true' };
    expect((await h.api('settings.set', turnOn)).statusCode).toBe(202);
    expect((await h.mcp.callTool('settings.set', turnOn)).content[0]?.text).toContain('pending_approval');
    expect((await h.stored('studio')).document).not.toHaveProperty('identity');

    expect(EXCLUSIONS.filter((entry) => entry.name.startsWith(PREFIX))).toEqual([]);
    expect(COMMAND_EXCLUSIONS.filter((entry) => entry.command.startsWith('contacts identities'))).toEqual([]);
  });
});
