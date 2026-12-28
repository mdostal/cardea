// PANT-3396: the guides for AI agents (skills/, AGENTS.md, llms.txt) name only what exists. Every tool call,
// operation, argument, setting, waiting kind and terminal command in them is checked against the registry and the
// command line, so renaming one without its guide fails here. The last test proves that the check catches each kind.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createProgram } from '../../src/cli/program.js';
import { GUIDES, MCP_PROMPTS, MCP_RESOURCES, readGuide } from '../../src/control/mcp/guides.js';
import { operations } from '../../src/operations/index.js';
import type { Operation } from '../../src/operations/types.js';
import { SETTING_KEYS } from '../../src/settings/service.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const FILES = ['AGENTS.md', 'llms.txt', ...globSync('skills/*/*.md', { cwd: root }).sort()];
const read = (file: string): string => readFileSync(join(root, file), 'utf8');

const byName = new Map(operations.operations.map((op) => [op.name, op as Operation<any, any>]));
const program = createProgram({
  registry: operations,
  services: {} as never,
  env: {},
  stdout: () => {},
  stderr: () => {},
  setExitCode: () => {},
});

const fences = (text: string) =>
  [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(([, lang, body]) => ({ lang, body: body as string }));
const inline = (text: string) =>
  [...text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/`([^`\n]+)`/g)].map(([, code]) => code as string);

/** The tool calls shown as JSON: `{ "tool": ..., "arguments": {...} }`. */
function toolCalls(text: string): { tool: string; arguments: Record<string, unknown> }[] {
  return fences(text)
    .filter(({ lang }) => lang === 'json')
    .map(({ body }) => JSON.parse(body))
    .filter((one) => 'tool' in one);
}

function commandProblem(line: string): string | undefined {
  // What follows `cardea`, up to a comment or the end; `cardea` itself may be a path on a server.
  const [, rest] = /(?:^|[\s/])cardea((?: [^\s#]+)+)/.exec(line) ?? [];
  if (rest === undefined) return undefined;
  let at: Command = program;
  let words = 0;
  for (const word of rest.trim().split(' ')) {
    if (word.startsWith('--')) {
      if (!at.options.some((option) => option.long === word)) return `no option ${word}: cardea${rest}`;
      continue;
    }
    if (at.commands.length === 0) continue;
    const next = at.commands.find((one) => one.name() === word || one.aliases().includes(word));
    if (next === undefined) return `no command: cardea${rest}`;
    at = next;
    words += 1;
  }
  return words === 0 ? `no command: cardea${rest}` : undefined;
}

/** Everything a guide names that does not exist. */
function problemsIn(text: string): string[] {
  const problems: string[] = [];
  for (const call of toolCalls(text)) {
    const op = byName.get(call.tool);
    if (op === undefined) problems.push(`no operation: ${call.tool}`);
    else if (!op.surfaces.mcp) problems.push(`not on MCP: ${call.tool}`);
    else {
      // A `<placeholder>` stands for a value; its name must still be an argument.
      const parsed = op.input.safeParse(call.arguments);
      for (const issue of parsed.error?.issues ?? []) {
        const at = issue.path[0] as string | undefined;
        if (at !== undefined && /^<.+>$/.test(String(call.arguments[at]))) continue;
        problems.push(`${call.tool}: ${at ?? ''} ${issue.message}`);
      }
      const { key } = call.arguments;
      if (call.tool === 'settings.set' && !SETTING_KEYS.includes(key as string)) problems.push(`no setting: ${key}`);
    }
  }
  for (const code of inline(text)) {
    if (/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(code) && !/\.(md|txt|json|toml|yaml|ts)$/.test(code)) {
      const op = byName.get(code);
      // `next.step` is a field of the overview.
      if (op !== undefined ? !op.surfaces.mcp : !SETTING_KEYS.includes(code) && code !== 'next.step')
        problems.push(`no operation or setting: ${code}`);
    }
  }
  const lines = [...inline(text), ...fences(text).flatMap(({ lang, body }) => (lang === 'sh' ? body.split('\n') : []))];
  // `claude mcp add cardea -- cardea mcp`: the first `cardea` is the name of the server.
  for (const line of lines) {
    const problem = commandProblem(line.replace(/^(claude|codex) mcp add cardea --/, ''));
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}

describe('the guides for AI agents (PANT-3396)', () => {
  it.each(FILES)('%s names only operations, arguments, settings and commands that exist', (file) => {
    expect(problemsIn(read(file))).toEqual([]);
  });

  it.each(FILES)('%s links to files that ship beside it', (file) => {
    for (const [, link] of read(file).matchAll(/\]\((?!https:)([^)#]+)\)/g))
      expect(existsSync(join(root, dirname(file), link as string)), link).toBe(true);
  });

  it('each skill has a name that is its folder, and a description that fits a skill loader', () => {
    const skills = FILES.filter((file) => file.endsWith('/SKILL.md'));
    expect(skills).toHaveLength(4);
    for (const file of skills) {
      const front = parse(/^---\n([\s\S]*?)\n---\n/.exec(read(file))?.[1] ?? '');
      expect(front.name).toBe(file.split('/')[1]);
      expect(front.description.length).toBeGreaterThan(80);
      expect(front.description.length).toBeLessThanOrEqual(1024);
    }
  });

  it('serves every guide as a prompt and a resource, without the front matter', () => {
    const served = new Set([...GUIDES.map((guide) => guide.file), 'cardea-setup/connect.md']);
    expect([...served].map((file) => `skills/${file}`).sort()).toEqual(
      FILES.filter((one) => one.startsWith('skills/')),
    );
    for (const one of [...MCP_PROMPTS, ...MCP_RESOURCES]) expect(one.text()).toMatch(/^# /);
    expect(readGuide('cardea-setup/SKILL.md')).not.toContain('description: Set up Cardea');
  });

  it('the settings guide says truthfully what is applied at once and what waits for a person', () => {
    const [, now, waits] = /## Applied at once([\s\S]*)## Waits for a person([\s\S]*?)\n## /.exec(
      read('skills/cardea-settings/SKILL.md'),
    ) as unknown as [string, string, string];
    const asks = ({ tool, arguments: args }: ReturnType<typeof toolCalls>[number]) => {
      const op = byName.get(tool) as Operation<any, any>;
      return op.class === 'approval_required' || op.approvalRequiredWhen?.(args, {} as never) === true;
    };
    expect(toolCalls(now).map(asks)).toEqual([false, false, false, false]);
    expect(toolCalls(waits).map(asks)).toEqual([true, true]);
    // The settings its table names, with the value the table gives where only one value asks.
    const values: Record<string, string> = { level: 'responding', 'response_rules.may_respond': 'true' };
    const keys = inline(waits).filter((code) => SETTING_KEYS.includes(code));
    expect(keys.length).toBeGreaterThan(8);
    for (const key of keys)
      expect(asks({ tool: 'settings.set', arguments: { slug: 'studio', key, value: values[key] ?? '30' } }), key).toBe(
        true,
      );
  });

  it('catches what does not exist', () => {
    const call = (tool: string, args: object) => `\`\`\`json\n${JSON.stringify({ tool, arguments: args })}\n\`\`\`\n`;
    const caught: [string, RegExp][] = [
      [call('setup.overveiw', {}), /no operation: setup\.overveiw/],
      [call('init', {}), /not on MCP: init/],
      [call('try.start', { slug: 'studio', caller: 'x' }), /try\.start: .*caller/],
      [call('try.say', { text: 'Hello' }), /try\.say: session_id/],
      [call('settings.set', { slug: 'studio', key: 'persona.mood', value: 'x' }), /no setting: persona\.mood/],
      ['Use `calls.lists` now.', /no operation or setting: calls\.lists/],
      ['Use `meetings.leave` now.', /no operation or setting: meetings\.leave/],
      ['Run `cardea aprove <id>`.', /no command: cardea aprove/],
      ['```sh\ncardea mcp --scopes write\n```\n', /no option --scopes/],
    ];
    for (const [text, problem] of caught) expect(problemsIn(text).join('\n'), text).toMatch(problem);
  });
});
