import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Secret } from '@cardea/conversation';
import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createProgram } from '../../src/cli/program.js';
import { cliWiring } from '../../src/cli/services.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { isInitialised, listReceptionists } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import { slugField } from '../../src/operations/ops/fields.js';

const example = fileURLToPath(new URL('../../../../docs/setup-apply.yaml', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'cardea-apply-')) as HomePath;
  dirs.push(home);
  const env = { CARDEA_HOME: home };
  const { services } = cliWiring(env);
  const prompts: string[] = [];
  const errors: string[] = [];
  const runtime: CliRuntime = {
    services,
    env,
    registry: operations,
    isTerminal: true,
    stdout: (text) => prompts.push(text),
    stderr: (text) => errors.push(text),
    setExitCode: () => {},
    ask: async (text) => {
      prompts.push(text);
      return text.includes('Type "approve"') ? 'approve' : 'yes';
    },
    askSecret: async (field) => {
      prompts.push(`secret ${field.name}`);
      return Secret.of('typed-only');
    },
  };
  const run = async (...args: string[]) => {
    await createProgram(runtime).parseAsync(['node', 'cardea', ...args]);
  };
  return { home, services, runtime, run, prompts, errors };
}
it('reviews every change before creation, then repeats without writes', async () => {
  const { home, run, prompts, errors, services } = fixture();
  await run('setup', 'apply', example);
  expect(errors).toEqual([]);
  expect(prompts[0]).toContain('meetings.auto_join : unset -> "trusted_organisers"');
  expect(prompts[0]).toContain('booking.create_mode : unset -> "book"');
  expect(prompts.slice(1).some((p) => p.startsWith('meetings.joiners'))).toBe(true);
  expect(prompts.slice(1).some((p) => p.startsWith('recording.audio_default'))).toBe(true);
  const before = await services.showSettings(home, slugField.parse('example-studio'));
  expect(JSON.stringify(before)).toContain('trusted_organisers');
  await run('setup', 'apply', example);
  expect(errors).toEqual([]);
  expect(prompts.join(' ')).toContain('No changes');
  expect(await services.showSettings(home, slugField.parse('example-studio'))).toEqual(before);
});
it('rejects a bad field, inline key, file reference or late refusal before writing', async () => {
  const { home, run, errors, runtime } = fixture();
  const file = join(home, 'bad.yaml');
  for (const extra of ['bogus: true', 'llm.openai.API_KEY: private', 'llm.openai.API_KEY_FILE: /missing']) {
    writeFileSync(file, readFileSync(example, 'utf8').replace('answers:', `answers:\n  ${extra}`));
    await run('setup', 'apply', file);
    expect(isInitialised(home)).toBe(false);
  }
  expect(errors.join('')).not.toContain('private');
  runtime.ask = async (prompt) => (prompt.startsWith('meetings.joiners') ? 'no' : 'yes');
  await run('setup', 'apply', example);
  expect(isInitialised(home)).toBe(false);
});
it('queues one API approval, replays the summary, prompts for the key and gates MCP', async () => {
  const { home, run, services, prompts, errors } = fixture();
  await run('setup', 'apply', example);
  expect(errors).toEqual([]);
  const approvals = createTerminalApprovals({ home, ops: operations, services });
  const app = Fastify();
  try {
    registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
    await app.register(createApiPlugin(operations, { home, services, approvals }));
    const payload = parse(readFileSync(example, 'utf8'));
    payload.slug = 'second';
    delete payload.answers['llm.openai-compatible.baseUrl'];
    delete payload.answers['llm.openai-compatible.model'];
    payload.answers['adapters.llm'] = 'llm.openai';
    payload.answers['llm.openai.model'] = 'gpt-6.1-terra';
    payload.secrets = ['llm.openai.API_KEY'];
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/setup.apply',
      headers: { authorization: 'Bearer test-token' },
      payload,
    });
    expect(response.statusCode, response.body).toBe(202);
    const [pending] = await approvals.list();
    expect(await approvals.list()).toHaveLength(1);
    expect(pending?.summary).toContain('llm.openai.API_KEY');
    expect(await listReceptionists(home)).toHaveLength(1);
    await run('approve', response.json().data.pending_approval.id);
    expect(errors).toEqual([]);
    expect(prompts.join('')).toContain(pending?.summary);
    expect(prompts).toContain('secret llm.openai.API_KEY');
    expect(prompts.join('')).not.toContain('typed-only');
    expect(await listReceptionists(home)).toHaveLength(2);
    const mcp = createMcpServer(operations, { home, services, approvals }, { scope: 'full' });
    await mcp.callTool('setup.apply', { ...payload, slug: 'third' });
    await mcp.close();
    expect((await approvals.list()).map((x) => x.surface)).toEqual(['mcp']);
  } finally {
    await app.close();
  }
});

it('previews both Google adapters with terminal-only grant names and matching calendars', async () => {
  const { home, services } = fixture();
  const data = parse(readFileSync(example, 'utf8'));
  data.secrets = [];
  for (const id of ['calendar', 'booking']) {
    data.answers[`adapters.${id}`] = `${id}.google`;
    data.answers[`${id}.google.clientId`] = 'example.apps.googleusercontent.com';
    data.answers[`${id}.google.calendar`] = 'desk@example.org';
    data.secrets.push(`${id}.google.CLIENT_SECRET`, `${id}.google.REFRESH_TOKEN`);
  }
  const review = await operations.get('setup.apply')?.confirm?.batch?.({ home, services }, data);
  expect(review?.summary).toContain('adapters.calendar');
  expect(review?.summary).toContain('adapters.booking');
  expect(review?.fields.map((field) => field.name)).toEqual(data.secrets);
  expect(isInitialised(home)).toBe(false);
});
