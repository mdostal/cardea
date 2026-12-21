// PANT-2741 at the terminal, end to end: `init` and `receptionist add` asked by a person who types
// only the name callers hear. The short name is filled in from it; the second receptionist with the
// same name gets the next free short name, because the home already holds the first.
import { afterEach, describe, expect, it } from 'vitest';
import type { CliRuntime } from '../../src/operations/commander.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { type FakeInstall, fakeInstall } from '../support/fake-providers.js';
import { type ScriptedPrompter, scriptedPrompter } from '../wizard/support.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

/** What the person types: the name, and the recording choice; Enter for everything else. */
const NAME_ONLY = { brand: 'Example Tax Desk', 'recording.audio_default': false };

const collectWith =
  (h: FakeInstall, prompter: ScriptedPrompter): CliRuntime['collect'] =>
  (answers, scope) =>
    collectAnswers({ registry: h.registry, prompter, answers, ...(scope ? { scope } : {}) });

describe('the short name at the terminal (PANT-2741)', () => {
  it('is filled in from the name, and a second receptionist of the same name gets the next free one', async () => {
    install = fakeInstall();
    const h = install;

    const first = scriptedPrompter(NAME_ONLY);
    const init = await h.run(['init'], { collect: collectWith(h, first) });
    expect(init.err).toBe('');
    expect(init.exitCode).toBe(0);
    expect(first.asked).toContain('slug');

    const second = scriptedPrompter(NAME_ONLY);
    const add = await h.run(['receptionist', 'add'], { collect: collectWith(h, second) });
    expect(add.err).toBe('');
    expect(add.exitCode).toBe(0);

    const listed = await h.run(['receptionist', 'list']);
    expect(listed.out).toContain('example-tax-desk');
    expect(listed.out).toContain('example-tax-desk-2');

    // A script is not given the suggestion: without the short name `--yes` stops, naming it.
    const scripted = await h.run(['receptionist', 'add', '--yes', '--brand', 'Example Tax Desk']);
    expect(scripted.exitCode).not.toBe(0);
    expect(scripted.err).toContain('slug');
    expect((await h.run(['receptionist', 'list'])).out).not.toContain('example-tax-desk-3');
  });
});
