// C4.13: the message channel conformance suite runs against every harness under
// `message-harnesses/` (a later adapter adds one file there and edits nothing here), and names the
// fault of each deliberately broken adapter.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { channelKindOf } from '../../src/channels/kind.js';
import { BROKEN_ADAPTERS } from './message-broken.js';
import { MESSAGE_CASES, type MessageHarnessFile, messageChannelConformance } from './message-channel.suite.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'message-harnesses');
const HARNESSES: MessageHarnessFile[] = [];
for (const file of readdirSync(dir)
  .filter((name) => name.endsWith('.ts'))
  .sort()) {
  const loaded = (await import(join(dir, file))) as { harness: MessageHarnessFile };
  HARNESSES.push(loaded.harness);
}

for (const harness of HARNESSES) messageChannelConformance(harness, vitest);

/** Runs the suite against one adapter outside vitest and returns the names of the cases it failed. */
async function failedCases(harness: MessageHarnessFile): Promise<string[]> {
  const tests: { name: string; fn: () => unknown }[] = [];
  messageChannelConformance(harness, {
    describe: (_name, fn) => fn(),
    it: (name, fn) => void tests.push({ name, fn }),
    expect: vitest.expect,
  });
  const failed: string[] = [];
  for (const test of tests) {
    try {
      await test.fn();
    } catch {
      failed.push(test.name);
    }
  }
  return failed;
}

describe('the frozen message contract (C4.95)', () => {
  it('all adapters', async () => {
    // Every message channel this build ships has a harness here, so none is trusted without the suite.
    const shipped = ADAPTERS.filter((one) => channelKindOf(one) === 'message').map(({ id }) => id);
    expect(shipped.sort()).toEqual([
      'channel.a2a',
      'channel.discord',
      'channel.gmail',
      'channel.imap',
      'channel.slack',
      'channel.telegram',
    ]);
    expect(HARNESSES.map(({ id }) => id).sort()).toEqual(
      [...shipped, 'channel.console', 'channel.text-scripted'].sort(),
    );
    for (const harness of HARNESSES) expect(await failedCases(harness), harness.id).toEqual([]);
  });
});

describe('message channel conformance (C4.13)', () => {
  it('suite passes good adapters and names the fault', async () => {
    const ids = HARNESSES.map((h) => h.id);
    expect(ids).toEqual(expect.arrayContaining(['channel.console', 'channel.text-scripted']));
    for (const harness of HARNESSES) expect(await failedCases(harness), harness.id).toEqual([]);
    for (const broken of BROKEN_ADAPTERS) {
      expect(await failedCases(broken.harness), broken.harness.id).toEqual([broken.fails]);
    }
    expect(Object.values(MESSAGE_CASES)).toHaveLength(8);
  });
});
