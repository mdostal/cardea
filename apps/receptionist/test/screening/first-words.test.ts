// PANT-3609 (D136): the first words on a call are the operator's choice, and "automated assistant" is not in them
// unless the operator put it there.
import { afterEach, describe, expect, it } from 'vitest';
import { defaultGreeting, renderGreeting, teamGreeting, writtenGreeting } from '../../src/screening/config.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const OLD = 'Hello, this is the automated assistant for Example Studio. Who am I speaking with?';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('the default first words', () => {
  it('say who answers and for whom, and nothing about being automated', () => {
    expect(defaultGreeting('Example Studio', 'Emily')).toBe(
      'Hello, this is Emily with Example Studio. Who am I speaking with?',
    );
    expect(defaultGreeting('Example Studio')).toBe('Hello, you have reached Example Studio. Who am I speaking with?');
    expect(teamGreeting('Example Studio', 'Emily')).toBe(
      'Hello, this is Emily with Example Studio. What can I do for you?',
    );
  });

  it('replace the old default that installs stored, and never a line somebody wrote', () => {
    expect(writtenGreeting(OLD, 'Example Studio')).toBeUndefined();
    expect(writtenGreeting(OLD.replace('Who am I speaking with?', 'What can I do for you?'), 'Example Studio')).toBe(
      teamGreeting('Example Studio'),
    );
    const own = 'Hello, I am the automated assistant of Example Studio.';
    expect(writtenGreeting(own, 'Example Studio')).toBe(own);
    expect(writtenGreeting(undefined, 'Example Studio')).toBeUndefined();
  });

  it('fill in the name and whom it answers for', () => {
    const line = 'Hi, {name} here at {answers_for}.';
    expect(renderGreeting(line, 'Example Studio', 'Emily')).toBe('Hi, Emily here at Example Studio.');
    expect(renderGreeting(line, 'Example Studio')).toBe('Hi, Example Studio here at Example Studio.');
  });
});

it('calls.opening_line is shown as default, and a change waits for a person', async () => {
  install = fakeInstall();
  expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
  const shown = await install.run(['settings', 'show', SLUG]);
  expect(shown.out).toMatch(/^calls\.opening_line\s+default$/m);
  const set = (value: string) => install?.run(['settings', 'set', SLUG, 'calls.opening_line', value]);
  const asked = await set('Hi, {name} here.');
  expect(asked?.err).toContain('A person must confirm this');
  expect((await install.run(['settings', 'show', SLUG])).out).toMatch(/^calls\.opening_line\s+default$/m);
});
