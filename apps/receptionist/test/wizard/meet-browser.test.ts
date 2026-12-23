// J3.94: the browser bot is set up by a person at the terminal. The API and MCP only ask for it; Cardea
// prints the one command that starts it, runs nothing, and adds the joiner once the bot answers.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEET_BROWSER_ID } from '../../src/adapters/channel/meet-browser/settings.js';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { slug } from '../store/fixtures.js';
import { fakeMeetBot } from '../support/fake-meet-bot.js';
import { SLUG } from '../support/fake-providers.js';

let h: MeetingsHome;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) await close();
});

const joiners = async () => {
  const stored = await receptionistSettings(h.home, slug(SLUG));
  if (!stored.ok) throw new Error(stored.reason);
  return meetingsOf(stored.settings.document as SettingsDocument).joiners;
};

/** A person who approves and then answers the wait for the bot with `lines`, in order. */
const answering = (...lines: (string | (() => string))[]) => {
  const questions: string[] = [];
  return {
    questions,
    isTerminal: true,
    confirm: true,
    ask: async (question: string) => {
      questions.push(question);
      const code = /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1];
      if (code !== undefined) return code;
      const next = lines.shift();
      if (next === undefined) throw new Error(`nobody answers: ${question}`);
      return typeof next === 'function' ? next() : next;
    },
  };
};

describe('setting up the browser bot (J3.94)', () => {
  it('set up in the terminal; Cardea starts no container', async () => {
    h = await meetingsHome({ realJoiners: true });
    closers.push(() => h.close());
    // Container programs that leave a trace when anything runs them.
    const bin = join(dirname(h.home), 'bin');
    const trace = join(dirname(h.home), 'container-ran');
    mkdirSync(bin);
    for (const name of ['docker', 'podman', 'nerdctl']) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "$0 $@" >> '${trace}'\n`);
      chmodSync(join(bin, name), 0o755);
    }
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);

    const bot = fakeMeetBot();
    const served = await bot.listen();
    closers.push(() => served.close());
    const port = new URL(served.url).port;
    const input = { slug: SLUG, adapter: MEET_BROWSER_ID, settings: { loopback_url: served.url } };

    const asked = await h.api('meetings.joiners.add', input);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const id = asked.body.data.pending_approval.id as string;
    const viaMcp = await h.mcp.callTool('meetings.joiners.add', input);
    expect(viaMcp.content[0]?.text).toContain(id);
    expect(await joiners()).toEqual([]);
    expect(served.requests).toEqual([]);

    // Not the right bot at first: it says so, asks again, and adds nothing until the test succeeds.
    const all = bot.tools;
    bot.tools = [];
    let between: unknown;
    const person = answering('', () => {
      bot.tools = all;
      return '';
    });
    const ask = person.ask;
    person.ask = async (question) => {
      if (person.questions.length === 2) between = await joiners();
      return ask(question);
    };
    const approved = await h.run(['approve', id], person);
    expect(approved.err).toBe('');
    expect(between).toEqual([]);
    expect(await joiners()).toEqual([
      {
        id: MEET_BROWSER_ID,
        settings: {
          loopback_url: served.url,
          google_meet_chrome: 'extension',
          extension_port: 47831,
          meet_camera: 'stills',
          display: 'auto',
          display_existing_ok: false,
          speech: 'captions',
        },
      },
    ]);

    // One command, pinned by digest and bound to this machine.
    const commands = approved.out.split('\n').filter((line) => /^\s*(docker|podman) /.test(line));
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/ghcr\.io\/joinly-ai\/joinly@sha256:[0-9a-f]{64}$/);
    expect(commands[0]).toContain(`-p 127.0.0.1:${port}:8000 `);
    expect(approved.out).toContain('Not yet: ');
    // What the operator has to know first is in the same text.
    for (const said of ['Cardea does not start', 'terms', 'dial-in', 'no password', 'GB of disk']) {
      expect(approved.out, said).toContain(said);
    }
    expect(existsSync(trace)).toBe(false);
  });

  it('a person can stop, and nothing changes', async () => {
    h = await meetingsHome({ realJoiners: true });
    closers.push(() => h.close());
    const served = await fakeMeetBot().listen();
    const file = join(dirname(h.home), 'bot.json');
    writeFileSync(file, JSON.stringify({ loopback_url: served.url }));
    await served.close();
    const argv = ['meetings', 'joiners', 'add', SLUG, MEET_BROWSER_ID, '--settings', file];
    const run = await h.run(argv, answering('', 'stop'));
    expect(run.out).toContain('Not yet: the meeting bot is not reachable on this machine.');
    expect(run.err).toContain('nothing changed');
    expect(run.exitCode).toBe(1);
    expect(await joiners()).toEqual([]);
  });

  it('is not offered as the channel people call', async () => {
    h = await meetingsHome({ realJoiners: true });
    closers.push(() => h.close());
    const plan = JSON.stringify(buildWizardPlan(h.registry, presetOf({}), {}));
    expect(plan).not.toContain(MEET_BROWSER_ID);
    const made = await h.services.setAdapter(
      h.home,
      { slug: slug(SLUG), capability: 'channel', adapter: MEET_BROWSER_ID },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    expect(made).toMatchObject({ ok: false, reason: expect.stringContaining('cardea meetings joiners add') });
  });
});
