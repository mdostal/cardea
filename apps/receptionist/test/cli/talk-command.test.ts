// S1.36: `cardea talk` takes no secret as a flag, fails naming the fix, and replays a fixture end to end.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { afterAll, describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import { operations } from '../../src/operations/index.js';
import { baseConfig } from '../screening/fixtures.js';
import { conversationFixture } from '../support/scripted-conversation.js';
import { cardea } from './helpers.js';

const SECRET_FLAG = /key|token|secret|password|credential|api/i;

const scratch = mkdtempSync(join(tmpdir(), 'cardea-talk-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function talkCommand(): Command {
  const program = createProgram({
    registry: operations,
    services: cliServices(),
    env: {},
    stdout: () => undefined,
    stderr: () => undefined,
    setExitCode: () => undefined,
  });
  const talk = program.commands.find((c) => c.name() === 'talk');
  if (!talk) throw new Error('no talk command');
  return talk;
}

function configFile(): string {
  const file = join(scratch, 'screening.json');
  writeFileSync(file, JSON.stringify(baseConfig()));
  return file;
}

describe('cardea talk (S1.36)', () => {
  it('no secret flags; named error', async () => {
    const talk = talkCommand();
    const names = talk.options.flatMap((o) => [o.long ?? '', o.short ?? '', o.name()]);
    expect(talk.options.map((o) => o.long)).toEqual([
      '--caller',
      '--script',
      '--config',
      '--voice',
      '--vouched',
      '--intake',
      '--home',
    ]);
    expect(names.filter((name) => SECRET_FLAG.test(name))).toEqual([]);

    const noSlug = await cardea({}, 'talk');
    expect(noSlug.exitCode).toBe(1);
    expect(noSlug.err).toContain('cardea talk <slug>');

    const badSlug = await cardea({}, 'talk', 'Not A Slug');
    expect(badSlug.exitCode).toBe(1);
    expect(badSlug.err).toMatch(/^error: cardea talk: /);

    const noConfig = await cardea({}, 'talk', 'studio');
    expect(noConfig.exitCode).toBe(1);
    expect(noConfig.err).toContain('--config <file>');

    const noModel = await cardea({}, 'talk', 'studio', '--config', configFile());
    expect(noModel.exitCode).toBe(1);
    expect(noModel.err).toContain('CARDEA_TALK_PROVIDER');
    expect(noModel.err).toContain('--script <file>');
  });

  it('replays a fixture and prints the one-line outcome', async () => {
    const run = await cardea(
      {},
      'talk',
      'studio',
      '--config',
      configFile(),
      '--script',
      conversationFixture('fit-forward.convo.yaml'),
    );
    expect(run.err).toBe('');
    expect(run.exitCode).toBe(0);
    const lines = run.out.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^receptionist: /);
    expect(lines.at(-1)).toBe('would forward to Studio desk');
  });
});
