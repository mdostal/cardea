// S1.59: `cardea messages list <slug> --unread` lists unread messages newest first with their ids
// and the quoted-text header; `cardea messages read` takes one off the list and is audited.
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { registerCommands as registerCalls } from '../../src/cli/commands/calls.js';
import { registerCommands as registerMessages } from '../../src/cli/commands/messages.js';
import { QUOTED_HEADER } from '../../src/cli/output.js';
import { bindCliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import type { Slug } from '../../src/store/slug.js';
import { callWithMessage, type Fixture, homeWith, seed } from '../calls-store/fixtures.js';

function cli(f: Fixture) {
  const out: string[] = [];
  const err: string[] = [];
  const program = new Command('cardea').exitOverride();
  registerMessages(program);
  registerCalls(program);
  bindCliRuntime(program, {
    registry: operations,
    services: f.services,
    env: {},
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    setExitCode: vi.fn(),
  });
  const run = async (...args: string[]) => {
    out.length = 0;
    err.length = 0;
    await program.parseAsync(['node', 'cardea', ...args, '--home', f.home]);
    return { out: out.join(''), err: err.join('') };
  };
  return run;
}

describe('cardea messages (S1.59)', () => {
  it('unread list shrinks after read', async () => {
    const f = await homeWith(['studio']);
    await seed(f, 'studio', [callWithMessage(1), callWithMessage(2), callWithMessage(3)]);
    const run = cli(f);

    const first = await run('messages', 'list', 'studio', '--unread');
    expect(first.err).toBe('');
    const ids = [...first.out.matchAll(/id: (msg-\d+)/g)].map((m) => m[1]);
    expect(ids).toEqual(['msg-0003', 'msg-0002', 'msg-0001']);
    expect(first.out).toContain(QUOTED_HEADER);
    expect(first.out).toContain('caller_name: "Example Caller 3"');

    const read = await run('messages', 'read', 'studio', 'msg-0002');
    expect(read.err).toBe('');
    expect(read.out).toContain('changed: true');

    const after = await run('messages', 'list', 'studio', '--unread', '--json');
    const parsed = JSON.parse(after.out) as { messages: { id: string }[] };
    expect(parsed.messages.map((m) => m.id)).toEqual(['msg-0003', 'msg-0001']);

    // Reading again changes nothing; the full list still has all three.
    expect((await run('messages', 'read', 'studio', 'msg-0002')).out).toContain('changed: false');
    const all = JSON.parse((await run('messages', 'list', 'studio', '--json')).out) as { messages: unknown[] };
    expect(all.messages).toHaveLength(3);

    const store = await f.stores.get(f.slugs.studio as Slug);
    expect(await store.all("select subject_id, actor from audit_log where kind = 'message_read'")).toEqual([
      { subject_id: 'msg-0002', actor: 'operator' },
    ]);
  });

  it('shows one message and one call', async () => {
    const f = await homeWith(['studio']);
    const call = callWithMessage(1);
    await seed(f, 'studio', [call]);
    const run = cli(f);
    const shown = await run('messages', 'show', 'studio', 'msg-0001');
    expect(shown.out).toContain(QUOTED_HEADER);
    const calls = await run('calls', 'list', 'studio');
    expect(calls.out).toContain(call.callId);
    // Who called and what about came from outside: only below the header that marks it as quoted (PANT-3425).
    const [facts, quoted] = calls.out.split(QUOTED_HEADER);
    expect(facts).not.toMatch(/Example Caller|call back about/);
    expect(quoted).toContain('caller_name: "Example Caller 1"');
    expect(quoted).toContain('about: "The caller asked for a call back about a project."');
    const one = await run('calls', 'show', 'studio', call.callId);
    expect(one.out).toContain('transcript:');
    expect(one.out).toContain('"I would like a call back about a project."');
    const missing = await run('messages', 'show', 'studio', 'msg-9999');
    expect(missing.err).toMatch(/^error: There is no such message/);
  });
});
