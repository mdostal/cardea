// PANT-3396, `npm run acceptance:agent`: an AI client connected over MCP takes an empty home to a finished test
// talk, the way skills/cardea-setup says. It is the built `cardea mcp` over real stdio with the SDK's own client;
// the model is a loopback fake behind the test pack, so nothing leaves this machine. What only a person may do is
// done as a person does it: the exact command setup.overview names, run in a real terminal, with the code typed
// back and the key typed at the masked prompt. The client never approves and never sees a token, a code or the key.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { describe, expect, it } from 'vitest';
import { TEST_HOME_MARKER, TEST_PACK_ENV } from '../../src/testing/pack.js';
import { responsesModelServer } from '../support/pack-servers.js';
import { ptyCommand } from '../support/script-pty.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { cleanups, scratchDir, track } from './binary-rig.js';

const cliEntry = resolve(fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url)));
const MODEL_KEY = ['test', 'model', 'key', 'typed-by-a-person'].join('-');

interface Answer {
  // biome-ignore lint/suspicious/noExplicitAny: each operation answers its own shape, checked where it is read.
  data: any;
  untrusted: Record<string, { text: string }>;
}

/**
 * Runs `command` as a person at a terminal: each step waits for what the screen shows, then types a reply and
 * Enter. The screen is matched with its spaces and frames taken out, as a prompt is drawn letter by letter.
 */
function atTerminal(
  command: string,
  env: NodeJS.ProcessEnv,
  steps: { see: RegExp; type(seen: RegExpMatchArray): string }[],
): Promise<{ code: number | null; screen: string }> {
  return new Promise((done, fail) => {
    const [program, args] = ptyCommand(command);
    const child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let screen = '';
    let from = 0;
    let at = 0;
    const onData = (chunk: Buffer) => {
      screen += stripVTControlCharacters(chunk.toString('utf8')).replace(/[\s│└┌◆◇]+/g, '');
      const step = steps[at];
      const seen = step?.see.exec(screen.slice(from));
      if (step === undefined || seen === null || seen === undefined) return;
      at += 1;
      from = screen.length;
      child.stdin.write(`${step.type(seen)}\r`);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', fail);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, screen });
    });
  });
}

describe('acceptance:agent (PANT-3396)', () => {
  it('an MCP client takes an empty home to a finished test talk, and a person approves and types the key', async () => {
    const model = track(
      await responsesModelServer(MODEL_KEY, [
        { say: 'Hello Riley. What is the call about?', action: null, facts: { name: 'Riley Sample' }, brings: 'work' },
        { say: 'That sounds like a good fit.', action: null, facts: { reason: 'a design project' }, brings: 'work' },
      ]),
    );
    const root = scratchDir('cardea-agent-');
    const home = join(root, 'home');
    mkdirSync(home, { mode: 0o700 });
    // The only file in the home: it lets the fakes in (testing/pack.ts). There is no instance here.
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const pack = join(root, 'pack.json');
    writeFileSync(pack, JSON.stringify({ v: 1, hosts: { 'api.openai.com': model.url } }));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'cardea'), `#!/bin/sh\nexec '${process.execPath}' '${cliEntry}' "$@"\n`);
    chmodSync(join(bin, 'cardea'), 0o755);
    const { CARDEA_HOME: _outer, ...rest } = process.env;
    const person = { ...rest, CARDEA_TEST: '1', [TEST_PACK_ENV]: pack, PATH: `${bin}${delimiter}${process.env.PATH}` };

    // Every frame the client receives, to prove at the end that no protected value was ever in one.
    let received = '';
    let toolsChanged = 0;
    const client = new Client(
      { name: 'scripted-agent', version: '1.0.0' },
      {
        listChanged: {
          tools: {
            onChanged: () => {
              toolsChanged += 1;
            },
          },
        },
      },
    );
    const transport = new StdioClientTransport({
      command: join(bin, 'cardea'),
      args: ['mcp', '--scope', 'write'],
      env: { ...(person as Record<string, string>), CARDEA_HOME: home },
      stderr: 'pipe',
    });
    cleanups.push(() => client.close());
    await client.connect(transport);
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Answer> => {
      const result = await client.callTool({ name, arguments: args });
      received += JSON.stringify(result);
      expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).not.toBe(true);
      return result.structuredContent as unknown as Answer;
    };
    const overview = async () => (await call('setup.overview')).data;

    // 1. The empty home: a few tools, the guide, and a next step.
    expect((await client.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
      'setup.overview',
      'setup.prepare',
      'wizard.next',
      'wizard.stack',
    ]);
    const guide = await client.getPrompt({ name: 'set_up' });
    expect(JSON.stringify(guide)).toContain('setup.prepare');
    expect(await overview()).toMatchObject({ prepared: false, next: { step: 'prepare', tool: 'setup.prepare' } });

    // 2. Prepare it: the other tools appear in the same session.
    const prepared = await call('setup.prepare');
    expect(prepared.data.created).toEqual(['registry', 'operator token']);
    expect((await client.listTools()).tools.length).toBeGreaterThan(100);
    await expect.poll(() => toolsChanged).toBe(1);
    const token = /TOKEN[A-Z_]*=["']?([^"'\n]+)/.exec(readFileSync(join(home, SECRETS_FILE), 'utf8'))?.[1];
    expect(token?.length).toBeGreaterThan(20);

    // 3. The wizard, step by step, from what the person said; everything else takes its suggestion.
    const said: Record<string, string | boolean> = {
      'assistant.1.name': 'Emily',
      // In the person's own words, so a person approves the receptionist (D41).
      'assistant.1.manner': 'own',
      'assistant.1.words': 'Warm and a little dry',
      brand: 'Example Studio',
      slug: 'studio',
      blurb: 'Design consulting.',
      'where.skip': false,
      'where.place': 'this-machine',
      // Never a user service on the machine that runs this test.
      'where.start_at_boot': false,
      'adapters.llm': 'llm.openai',
      'screening.fit_criteria': 'Has a project starting within three months',
    };
    expect((await overview()).next).toMatchObject({ step: 'create_receptionist', tool: 'wizard.next' });
    const answers: Record<string, string | boolean> = {};
    let steps = 0;
    for (;;) {
      const { data } = await call('wizard.next', { answers });
      if (data.next === null) break;
      steps += 1;
      expect(steps, `the wizard is stuck at ${data.next.id}: ${JSON.stringify(data.problems)}`).toBeLessThan(80);
      for (const field of data.next.fields) {
        if (field.kind === 'secret' || answers[field.name] !== undefined) continue;
        answers[field.name] =
          said[field.name] ?? field.suggested ?? field.default ?? (field.kind === 'boolean' ? false : '');
      }
    }
    // An answer the setup would stop at goes back to the client: no person is asked to approve it.
    const wrong = await client.callTool({
      name: 'receptionist.add',
      arguments: { ...answers, 'adapters.llm': 'llm.nothing' },
    });
    expect(wrong.isError).toBe(true);
    expect(JSON.stringify(wrong.content)).toContain('adapters.llm must be one of');
    expect((await overview()).waiting_for_person).toEqual([]);
    // Models often write a yes or no as text; it is taken for what it says.
    const asText = Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, String(value)]));
    expect((await call('wizard.next', { answers: asText })).data.next).toBeNull();
    const added = await call('receptionist.add', asText);
    const id = added.data.pending_approval.id;

    // 4. It waits for a person: the client has the command and no way to approve.
    let now = await overview();
    expect(now.receptionists).toEqual([]);
    expect(now.next).toMatchObject({ step: 'wait_for_person', tool: null });
    expect(now.waiting_for_person).toMatchObject([{ kind: 'approval', approval_id: id }]);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    for (const kept of ['init', 'approve', 'refuse', 'token show']) expect(names).not.toContain(kept);
    let code = '';
    const approved = await atTerminal(now.waiting_for_person[0].command, person, [
      {
        see: /Code:([A-Z2-9]{6})Type.*applythischange:/,
        type: ([, shown]) => {
          code = shown ?? '';
          return code;
        },
      },
    ]);
    expect(approved.code, approved.screen).toBe(0);
    // The person read what they approved, with the answer that made it wait for them.
    expect(approved.screen).toContain('CreateEmilyforExampleStudio');
    expect(approved.screen).toContain('"Emily"isdescribedas"Warmandalittledry"');

    // 5. The receptionist exists and lacks its key: a person types it, at the masked prompt.
    now = await overview();
    expect(now.receptionists).toMatchObject([
      { slug: 'studio', state: 'ready', model: 'llm.openai', test_talk_ready: false, answers_callers: false },
    ]);
    const key = now.waiting_for_person.find((one: { kind: string }) => one.kind === 'protected_value');
    expect(now.next.say).toContain(key.command);
    const typed = await atTerminal(key.command, person, [
      { see: /Conversationmodel.*Enter:confirm/, type: () => '' },
      { see: /Model●.*Enter:confirm/, type: () => '' },
      { see: /APIkey_$/, type: () => MODEL_KEY },
      { see: /Changellmlikethis\?.*No/, type: () => '' },
    ]);
    expect(typed.code, typed.screen).toBe(0);
    expect(typed.screen).not.toContain(MODEL_KEY);

    // 6. The test talk, in the same session that began on the empty home.
    now = await overview();
    expect(now.waiting_for_person).toEqual([]);
    expect(now.next).toMatchObject({ step: 'test_talk', tool: 'try.start', arguments: { slug: 'studio' } });
    const started = await call(now.next.tool, now.next.arguments);
    expect(started.untrusted.opening_line?.text).toContain('Example Studio');
    const session_id = started.data.session_id;
    const first = await call('try.say', { session_id, text: 'Hello, my name is Riley Sample.' });
    expect(first.untrusted['replies[0]']?.text).toContain('Hello Riley');
    const second = await call('try.say', { session_id, text: 'We have a design project starting next month.' });
    expect(second.untrusted['replies[0]']?.text).toContain('good fit');
    expect([model.answered(), model.refused()]).toEqual([2, 0]);
    const ended = await call('try.end', { session_id });
    expect(ended.data).toMatchObject({ session_id, to_keep: [] });
    // Nothing of the talk was kept, and nobody was let through to callers.
    expect((await call('calls.list', { slug: 'studio' })).data.calls).toEqual([]);
    expect((await overview()).receptionists[0].answers_callers).toBe(false);

    // 7. What only a person holds never reached the client.
    expect(code).toHaveLength(6);
    for (const secret of [token as string, code, MODEL_KEY]) expect(received).not.toContain(secret);
  }, 240_000);
});
