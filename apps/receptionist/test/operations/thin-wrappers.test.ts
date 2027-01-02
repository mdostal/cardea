// B2.18: every CLI command is a thin wrapper over a registered operation (or a written exclusion),
// and a command module imports nothing that holds logic. This test runs unchanged in every phase:
// a command module lives in src/cli/commands/ and exports `registerCommands(program)`.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Command } from 'commander';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { registerCommands as registerA2a } from '../../src/cli/commands/a2a.js';
import { registerCommands as registerCalls } from '../../src/cli/commands/calls.js';
import { registerCommands as registerChannels } from '../../src/cli/commands/channels.js';
import { registerCommands as registerContacts } from '../../src/cli/commands/contacts.js';
import { registerCommands as registerDataHandling } from '../../src/cli/commands/data-handling.js';
import { registerCommands as registerDevPhone } from '../../src/cli/commands/dev-phone.js';
import { registerCommands as registerDoctor } from '../../src/cli/commands/doctor.js';
import { registerCommands as registerKnowledge } from '../../src/cli/commands/knowledge.js';
import { registerCommands as registerMeetings } from '../../src/cli/commands/meetings.js';
import { registerCommands as registerMessages } from '../../src/cli/commands/messages.js';
import { registerCommands as registerUsage } from '../../src/cli/commands/usage.js';
import { QUOTED_HEADER } from '../../src/cli/output.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import { bindCliRuntime, operationOf, operationsOf, registerOperationCommand } from '../../src/operations/commander.js';
import { COMMAND_EXCLUSIONS, type CommandExclusion } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { initOperation } from '../../src/operations/ops/init.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { liveSetup, playCall, withLiveCalls } from '../events-store/support.js';
import { SCENARIOS, type Scenario } from '../support/record-events.js';

const noFit = SCENARIOS.find((s) => s.name === 'no-fit-message') as Scenario;

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function commandModules(src: string): string[] {
  const dir = join(src, 'cli', 'commands');
  return existsSync(dir) ? listSourceFiles(dir) : [];
}

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Imports of command modules that are not commander, operations/, cli/output or cli/prompt. */
function commandImportFindings(src: string): string[] {
  const allowed = (from: string, specifier: string): boolean => {
    if (specifier === 'commander') return true;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return false;
    const target = resolve(dirname(from), specifier);
    const bare = target.slice(0, target.length - extname(target).length);
    return (
      inside(join(src, 'operations'), target) ||
      bare === join(src, 'cli', 'output') ||
      bare === join(src, 'cli', 'prompt') ||
      inside(join(src, 'cli', 'prompt'), target)
    );
  };
  return commandModules(src).flatMap((file) =>
    collectModuleReferences(parseFile(file))
      .filter((ref) => !allowed(file, ref.specifier))
      .map((ref) => `${relative(src, ref.file)}:${ref.line} imports ${ref.specifier}`),
  );
}

function leaves(command: Command, path: string[] = []): { path: string; command: Command }[] {
  if (command.commands.length === 0) return path.length === 0 ? [] : [{ path: path.join(' '), command }];
  const children = command.commands.flatMap((sub) => leaves(sub, [...path, sub.name()]));
  return operationOf(command) ? [{ path: path.join(' '), command }, ...children] : children;
}

/** Commands of `program` that wrap no registered operation and are not excluded; stale exclusions too. */
function programFindings(program: Command, exclusions: readonly CommandExclusion[]): string[] {
  const findings: string[] = [];
  const all = leaves(program);
  for (const { path, command } of all) {
    const name = operationOf(command);
    if (exclusions.some((e) => e.command === path)) continue;
    if (name === undefined) findings.push(`${path}: wraps no operation and is not in exclusions.ts`);
    else if (operations.get(name) === undefined) findings.push(`${path}: wraps ${name}, which is not registered`);
  }
  for (const e of exclusions) {
    if (e.reason.trim() === '') findings.push(`exclusion ${e.command}: has no reason`);
    if (!all.some((leaf) => leaf.path === e.command)) findings.push(`exclusion ${e.command}: names no command`);
  }
  return findings;
}

/** Loads every command module of `src` into one program and checks it. */
async function commandFindings(src: string, exclusions: readonly CommandExclusion[]): Promise<string[]> {
  const program = new Command('cardea');
  const findings: string[] = [];
  for (const file of commandModules(src)) {
    const mod = (await import(pathToFileURL(file).href)) as { registerCommands?: (program: Command) => void };
    if (typeof mod.registerCommands !== 'function') {
      findings.push(`${relative(src, file)}: exports no registerCommands(program)`);
    } else {
      mod.registerCommands(program);
    }
  }
  return [...findings, ...programFindings(program, exclusions)];
}

/** A fake application source tree in TMPDIR with one command module. */
function plantedSrc(name: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-commands-'));
  scratch.push(dir);
  const src = join(dir, 'src');
  mkdirSync(join(src, 'cli', 'commands'), { recursive: true });
  writeFileSync(join(src, 'cli', 'commands', name), contents);
  return src;
}

describe('CLI commands are thin wrappers (B2.18)', () => {
  it('every command wraps an operation', async () => {
    expect(await commandFindings(appSrc, COMMAND_EXCLUSIONS)).toEqual([]);
  });

  it('fails on a command that wraps no operation', async () => {
    const rogue = plantedSrc(
      'rogue.mjs',
      "export function registerCommands(program) {\n  program.command('rogue').action(() => {});\n}\n",
    );
    expect(await commandFindings(rogue, [])).toEqual(['rogue: wraps no operation and is not in exclusions.ts']);
    expect(await commandFindings(rogue, [{ command: 'rogue', reason: 'prints the version' }])).toEqual([]);

    const noExport = plantedSrc('bare.mjs', 'export const nothing = 1;\n');
    expect(await commandFindings(noExport, [])).toEqual([
      `${join('cli', 'commands', 'bare.mjs')}: exports no registerCommands(program)`,
    ]);
  });

  it('accepts a command made by registerOperationCommand and flags stale exclusions', () => {
    const program = new Command('cardea');
    registerOperationCommand(program, initOperation, { name: 'init' });
    program.command('receptionist').command('wipe');
    expect(programFindings(program, [])).toEqual(['receptionist wipe: wraps no operation and is not in exclusions.ts']);
    expect(programFindings(program, [{ command: 'receptionist wipe', reason: 'test' }])).toEqual([]);
    expect(programFindings(program, [{ command: 'gone', reason: 'test' }])).toEqual([
      'receptionist wipe: wraps no operation and is not in exclusions.ts',
      'exclusion gone: names no command',
    ]);
  });

  it('messages and calls wrap operations', () => {
    const program = new Command('cardea');
    registerMessages(program);
    registerCalls(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({
      'messages list': 'messages.list',
      'messages show': 'messages.show',
      'messages read': 'messages.mark_read',
      'calls list': 'calls.list',
      'calls show': 'calls.show',
      'calls compare': 'calls.compare',
      'calls recording': 'calls.recording.fetch',
      'calls notes': 'calls.notes',
      'calls send-actions': 'calls.actions.send',
      'calls items': 'calls.items',
      'calls tick': 'calls.items.tick',
      'calls label': 'calls.label',
      'calls archive': 'calls.archive',
      'calls review': 'calls.review',
      'calls reviews': 'calls.reviews',
      'calls review-export': 'calls.review.export',
      'calls judge': 'calls.judge',
      'calls score': 'calls.score',
      'calls improve': 'calls.improve',
      'calls improve-list': 'calls.improve.list',
      'calls improve-accept': 'calls.improve.accept',
      'calls improve-undo': 'calls.improve.undo',
      'calls improve-apply': 'calls.improve.apply',
      'calls live': 'calls.live.list',
      'calls events': 'calls.events',
      'calls recording-stop': 'calls.recording.stop',
      'calls recording-start': 'calls.recording.start',
      'calls say': 'calls.live.say',
      'calls take': 'calls.live.take',
      'calls release': 'calls.live.release',
      'calls forward': 'calls.live.forward',
      'calls end': 'calls.live.end',
    });
    expect(programFindings(program, [])).toEqual([]);
  });

  it('usage wraps its operation', () => {
    const program = new Command('cardea');
    registerUsage(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({ 'usage list': 'usage.list' });
    expect(programFindings(program, [])).toEqual([]);
  });

  it('channels wrap operations', () => {
    const program = new Command('cardea');
    registerChannels(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({
      'channels list': 'channels.list',
      'channels connect': 'channels.connect',
      'channels audience': 'channels.audience',
      'channels disconnect': 'channels.disconnect',
    });
    expect(programFindings(program, [])).toEqual([]);
  });

  it('meetings wrap operations', () => {
    const program = new Command('cardea');
    registerMeetings(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({
      'meetings list': 'meetings.list',
      'meetings sync': 'meetings.sync',
      'meetings yours calendars': 'meetings.yours.calendars',
      'meetings yours choose': 'meetings.yours.choose',
      'meetings yours list': 'meetings.yours.list',
      'meetings yours notes': 'meetings.yours.notes',
      'meetings yours send': 'meetings.yours.send',
      'meetings yours unsend': 'meetings.yours.unsend',
      'meetings notes-to show': 'meetings.notes_to.show',
      'meetings notes-to set': 'meetings.notes_to.set',
      'meetings show': 'meetings.show',
      'meetings approve': 'meetings.approve',
      'meetings assistant': 'meetings.assistant',
      'meetings research': 'meetings.research',
      'meetings decline': 'meetings.decline',
      'meetings join': 'meetings.join',
      'meetings admit': 'meetings.admit',
      'meetings tool': 'meetings.tool',
      'meetings here': 'meetings.here',
      'meetings leave': 'meetings.leave',
      'meetings open': 'meetings.open',
      'meetings test-call': 'meetings.test_call',
      'meetings test-calls': 'meetings.test_calls',
      'meetings test-call-result': 'meetings.test_call.result',
      'meetings test-call-correct': 'meetings.test_call.correct',
      'meetings mode': 'meetings.mode',
      'meetings cover set': 'meetings.cover',
      'meetings cover status': 'meetings.cover.status',
      'meetings stance set': 'meetings.stance',
      'meetings stance status': 'meetings.stance.status',
      'meetings cover reply': 'meetings.cover.reply',
      'meetings cover say': 'meetings.cover.say',
      'meetings companion set': 'meetings.companion',
      'meetings companion status': 'meetings.companion.status',
      'meetings companion slack set': 'meetings.companion.slack.set',
      'meetings companion slack verify': 'meetings.companion.slack.verify',
      'meetings companion slack status': 'meetings.companion.slack.status',
      'meetings companion slack clear': 'meetings.companion.slack.clear',
      'meetings companion reply': 'meetings.companion.reply',
      'meetings companion ask': 'meetings.companion.reply.ask',
      'meetings companion say': 'meetings.companion.reply.say',
      'meetings companion approve': 'meetings.companion.room_line.approve',
      'meetings intro approve': 'meetings.intro.approve',
      'meetings intro decline': 'meetings.intro.decline',
      'meetings joiners status': 'meetings.joiners.status',
      'meetings joiners add': 'meetings.joiners.add',
      'meetings joiners remove': 'meetings.joiners.remove',
      'meetings chat import': 'meetings.chat.import',
      'meetings chat list': 'meetings.chat.list',
      'meetings chat live': 'meetings.chat.live',
      'meetings start': 'meetings.start',
      'meetings capture start': 'meetings.capture.start',
      'meetings capture stop': 'meetings.capture.stop',
      'meetings capture status': 'meetings.capture.status',
      'meetings fallback report': 'meetings.fallback.report',
      'meetings fallback dismiss': 'meetings.fallback.dismiss',
      'meetings fallback status': 'meetings.fallback.status',
      'meetings transcript status': 'meetings.transcript.status',
      'meetings transcript fetch': 'meetings.transcript.fetch',
      'meetings transcript auto': 'meetings.transcript.auto',
      'meetings ways': 'meetings.ways',
      'meetings panel show': 'meetings.panel.show',
      'meetings panel set': 'meetings.panel.set',
      'meetings panel withdraw': 'meetings.panel.withdraw',
      'meetings contacts extract': 'meetings.contacts.extract',
      'meetings contacts list': 'meetings.contacts.list',
      'meetings contacts approve': 'meetings.contacts.approve',
      'meetings contacts reject': 'meetings.contacts.reject',
      'meetings contacts edit': 'meetings.contacts.edit',
      'meetings followup build': 'meetings.followup.build',
      'meetings followup show': 'meetings.followup.show',
    });
    expect(programFindings(program, [])).toEqual([]);
  });

  it('every a2a command is an operation, but for the token that is shown once (C4.71)', () => {
    const program = new Command('cardea');
    registerA2a(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({
      'a2a peers list': 'a2a.peers.list',
      'a2a peers add': 'a2a.peers.add',
      'a2a peers token': undefined,
      'a2a peers rotate': 'a2a.peers.rotate',
      'a2a peers remove': 'a2a.peers.remove',
    });
    const excluded = COMMAND_EXCLUSIONS.filter((e) => e.command.startsWith('a2a '));
    expect(excluded.map((e) => e.command)).toEqual(['a2a peers token']);
    expect(programFindings(program, excluded)).toEqual([]);
  });

  it('every knowledge and contacts command is an operation with a scope, none excluded (M5.30)', () => {
    const program = new Command('cardea');
    registerKnowledge(program);
    registerContacts(program);
    const wrapped = Object.fromEntries(leaves(program).map(({ path, command }) => [path, operationOf(command)]));
    expect(wrapped).toEqual({
      'knowledge add': 'knowledge.add',
      'knowledge update': 'knowledge.update',
      'knowledge list': 'knowledge.list',
      'knowledge public': 'knowledge.public',
      'knowledge show': 'knowledge.show',
      'knowledge search': 'knowledge.search',
      'knowledge remove': 'knowledge.remove',
      'knowledge import': 'knowledge.import',
      'knowledge draft': 'knowledge.draft',
      'knowledge drafts': 'knowledge.drafts',
      'knowledge scan': 'knowledge.scan',
      'knowledge publish': 'knowledge.publish',
      'knowledge site read': 'knowledge.site.read',
      'knowledge site stop': 'knowledge.site.stop',
      'knowledge facts list': 'knowledge.facts.list',
      'knowledge facts text': 'knowledge.facts.text',
      'knowledge facts talk': 'knowledge.facts.talk',
      'knowledge facts add': 'knowledge.facts.add',
      'knowledge facts edit': 'knowledge.facts.edit',
      'knowledge facts choose': 'knowledge.facts.choose',
      'knowledge facts look': 'knowledge.look.choose',
      'knowledge facts share': 'knowledge.facts.share',
      'knowledge approve': 'knowledge.approve',
      'contacts add': 'contacts.add',
      'contacts list': 'contacts.list',
      'contacts card show': 'contacts.card.show',
      'contacts card set': 'contacts.card.set',
      'contacts card remove': 'contacts.card.remove',
      'contacts show': 'contacts.show',
      'contacts find': 'contacts.find',
      'contacts import': 'contacts.import',
      'contacts link': 'contacts.link',
      'contacts identities list': 'contacts.identities.list',
      'contacts identities link': 'contacts.identities.link',
      'contacts identities unlink': 'contacts.identities.unlink',
      'contacts outbox list': 'contacts.outbox.list',
      'contacts outbox send': 'contacts.outbox.send',
      'contacts outbox drop': 'contacts.outbox.drop',
      'contacts sink show': 'contacts.sink.show',
      'contacts sink propose': 'contacts.sink.propose',
    });
    expect(programFindings(program, [])).toEqual([]);
    expect(COMMAND_EXCLUSIONS.filter((e) => /^(knowledge|contacts)\b/.test(e.command))).toEqual([]);
    for (const name of Object.values(wrapped)) {
      const operation = operations.get(name as string);
      expect(operation?.scopes.length, name).toBeGreaterThan(0);
      expect(operation?.surfaces, name).toEqual({ cli: true, api: true, mcp: true });
    }
  });

  it('calls live and events wrap operations', async () => {
    const program = new Command('cardea');
    registerCalls(program);
    const calls = program.commands.find((c) => c.name() === 'calls') as Command;
    const sub = (name: string) => calls.commands.find((c) => c.name() === name) as Command;
    expect(operationOf(sub('live'))).toBe('calls.live.list');
    expect(operationOf(sub('events'))).toBe('calls.events');
    expect(sub('live').registeredArguments.map((a) => a.name())).toEqual(['slug']);
    expect(sub('events').registeredArguments.map((a) => a.name())).toEqual(['slug', 'id']);
    expect(sub('events').options.map((o) => o.long)).toEqual(
      expect.arrayContaining(['--after-seq', '--limit', '--wait-ms', '--follow']),
    );

    // `--follow` reads page after page until the call has ended, printing caller text quoted.
    const f = await homeWith(['studio']);
    const live = liveSetup();
    const store = await f.stores.get(f.slugs.studio as Slug);
    const run = await playCall(live, store, noFit);
    const out: string[] = [];
    const err: string[] = [];
    const bound = new Command('cardea').exitOverride();
    bindCliRuntime(bound, {
      registry: operations,
      services: withLiveCalls(f, live),
      env: { CARDEA_HOME: f.home },
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      setExitCode: () => undefined,
    });
    registerCalls(bound);
    await bound.parseAsync(['calls', 'events', 'studio', run.sessionId, '--limit', '5', '--follow'], {
      from: 'user',
    });
    expect(err).toEqual([]);
    expect(out.length).toBeGreaterThan(2);
    const text = out.join('\n');
    expect(text).toContain(QUOTED_HEADER);
    expect(text).toContain(noFit.turns[0]);
    expect(text.indexOf(QUOTED_HEADER)).toBeLessThan(text.indexOf(noFit.turns[0] as string));
  });

  it('knowledge public wraps a sensitive read on every surface (M5.23)', () => {
    const program = new Command('cardea');
    registerKnowledge(program);
    expect(leaves(program).map(({ path, command }) => [path, operationOf(command)])).toContainEqual([
      'knowledge public',
      'knowledge.public',
    ]);
    const operation = operations.get('knowledge.public');
    expect(operation).toMatchObject({
      surfaces: { cli: true, api: true, mcp: true },
      scopes: ['read_sensitive'],
      slugArg: 'slug',
      mutates: false,
    });
    // Only the operator's own words are public, so no field is marked as outside text.
    expect(operations.untrustedPaths('knowledge.public')).toEqual([]);
  });

  it('erasing and exporting need an approval over the API, and the sweep is an operation (M5.77)', async () => {
    const program = new Command('cardea');
    registerDataHandling(program);
    expect(leaves(program).map(({ path, command }) => [path, operationOf(command)])).toEqual([
      ['contacts forget', 'contacts.forget'],
      ['memory export', 'memory.export'],
      ['memory account set', 'memory.account.set'],
      ['memory account show', 'memory.account.show'],
      ['memory account import', 'memory.account.import'],
      ['memory cards build', 'memory.cards.build'],
      ['memory move', 'memory.move'],
      ['retention run', 'retention.run'],
    ]);
    const surfaces = { cli: true, api: true, mcp: true };
    const gated = { surfaces, class: 'approval_required', scopes: ['admin'], mutates: true };
    expect(operations.get('contacts.forget')).toMatchObject(gated);
    expect(operations.get('memory.export')).toMatchObject(gated);
    expect(operations.get('retention.run')).toMatchObject({ surfaces, scopes: ['write'], mutates: true });

    const f = await homeWith(['studio']);
    const opened: string[] = [];
    const app = Fastify();
    registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
    await app.register(
      createApiPlugin(operations, {
        home: f.home,
        services: {
          ...f.services,
          dataHandling: async () => {
            opened.push('data');
            throw new Error('nothing may be opened before the approval');
          },
        },
      }),
    );
    for (const [name, input] of [
      ['contacts.forget', { slug: 'studio', phone: '+13125550123' }],
      ['memory.export', { slug: 'studio', to: join(f.home, 'exports', 'all.jsonl') }],
    ] as const) {
      const url = `/api/v1/operations/${name}`;
      const headers = { authorization: 'Bearer test-token' };
      // A caller that says it is confirmed is refused; the request itself only waits for a person.
      const confirmed = await app.inject({ method: 'POST', url, headers, payload: { ...input, confirmed: true } });
      expect(confirmed.statusCode, name).toBe(400);
      const asked = await app.inject({ method: 'POST', url, headers, payload: input });
      expect(asked.statusCode, name).toBe(202);
      expect(asked.json().data.pending_approval.id, name).toBeTypeOf('string');
    }
    expect(opened).toEqual([]);
    expect(existsSync(join(f.home, 'exports'))).toBe(false);
    await app.close();
  });

  it('doctor --fix calls the operation that repairs; doctor alone only reads', () => {
    const program = new Command('cardea');
    registerDoctor(program);
    const doctor = program.commands.find((c) => c.name() === 'doctor') as Command;
    expect(operationsOf(doctor)).toEqual(['doctor.run', 'doctor.fix']);
    expect(operations.get('doctor.run')).toMatchObject({ mutates: false, scopes: ['read'] });
    expect(operations.get('doctor.fix')).toMatchObject({ mutates: true, scopes: ['write'] });
  });

  it('talk is a documented exclusion', () => {
    expect(COMMAND_EXCLUSIONS).toContainEqual({
      command: 'talk',
      reason: 'interactive terminal session, not a request/response operation',
    });
  });

  it('dev-phone is a documented exclusion', () => {
    const exclusion = COMMAND_EXCLUSIONS.find((entry) => entry.command === 'dev-phone');
    // A development aid with its reason written down; it is hidden from `cardea --help`.
    expect(exclusion?.reason).toMatch(
      /^development aid that owns the process: .*from a config file, with no instance home/,
    );
    const program = new Command('cardea');
    registerDevPhone(program);
    const command = program.commands.find((c) => c.name() === 'dev-phone') as Command;
    expect(operationOf(command)).toBeUndefined();
    expect(
      programFindings(
        program,
        COMMAND_EXCLUSIONS.filter((e) => e.command === 'dev-phone'),
      ),
    ).toEqual([]);
    expect(programFindings(program, [])).toEqual(['dev-phone: wraps no operation and is not in exclusions.ts']);
    expect(program.helpInformation()).not.toContain('dev-phone');
  });

  it('command modules hold no logic imports', () => {
    expect(commandImportFindings(appSrc)).toEqual([]);
  });

  it('accepts commander, operations/, cli/output and cli/prompt', () => {
    const src = plantedSrc(
      'ok.ts',
      [
        "import { Command } from 'commander';",
        "import { operations } from '../../operations/index.js';",
        "import { registerOperationCommand } from '../../operations/commander.js';",
        "import { formatOutput } from '../output.js';",
        "import { ask } from '../prompt.js';",
        "import type { Thing } from '../prompt/types.js';",
        '',
      ].join('\n'),
    );
    expect(commandImportFindings(src)).toEqual([]);
  });

  it.each([
    '../../store/sqlite.js',
    '../../core/init.js',
    '../../home/resolve.js',
    '../../http/operator.js',
    '../../log/logger.js',
    '../outputs.js',
    'node:fs',
    'zod',
  ])('fails on a planted command module that imports %s', (specifier) => {
    const src = plantedSrc('planted.ts', `import { x } from '${specifier}';\nexport const y = x;\n`);
    expect(commandImportFindings(src)).toEqual([`${join('cli', 'commands', 'planted.ts')}:1 imports ${specifier}`]);
  });

  it('sees type-only, dynamic and re-export imports too', () => {
    const src = plantedSrc(
      'sneaky.ts',
      [
        "import type { Store } from '../../store/sqlite.js';",
        "export * from '../../core/main.js';",
        "export const load = () => import('../../home/token.js');",
        '',
      ].join('\n'),
    );
    expect(commandImportFindings(src)).toHaveLength(3);
  });
});
