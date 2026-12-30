// C4.95: the message contract is frozen after three platforms and the agent channel were built against it
// (D24). What is frozen is what an adapter is written against: the types below, as they are declared. To
// change one, run this file with `-u` and say in the pull request what every adapter has to do about it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESSAGE_CHANNEL_CONTRACT } from '../../src/contracts/index.js';

const read = (file: string) => readFileSync(new URL(`../../src/contracts/${file}`, import.meta.url), 'utf8');

/** One exported type as it is written, without its comments. */
function declared(source: string, name: string): string {
  const code = source.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const at = code.search(new RegExp(`^export (?:interface|type) ${name}\\b`, 'm'));
  if (at === -1) throw new Error(`the contract no longer exports ${name}`);
  const rest = code.slice(at);
  const end = rest.slice(1).search(/^(?:export|import|const|function) /m);
  return (end === -1 ? rest : rest.slice(0, end + 1)).replace(/\n\s*\n/g, '\n').trim();
}

const SURFACE = [
  'ChannelAdapterBase',
  'MessageKindChannel',
  'ThreadRef',
  'ExternalAuthor',
  'MailAuthResult',
  'InboundMail',
  'InboundEvent',
  'InboundSink',
  'MessageChannelParts',
  'MessageChannelAdapter',
];

describe('the message contract (C4.95)', () => {
  it('contract surface is frozen', async () => {
    // 2: `deliver` takes the permit of the check before sending and spends it before it calls the platform (s46-gate).
    expect(MESSAGE_CHANNEL_CONTRACT).toBe(2);
    const channel = read('channel.ts');
    const types = [
      ...SURFACE.map((name) => declared(channel, name)),
      // Not `ContactIdKind`: a new platform adds its own kind, which asks nothing of the others.
      declared(read('contact.ts'), 'ChannelIdentity'),
    ];
    await expect(`${types.join('\n\n')}\n`).toMatchFileSnapshot('./frozen/message-channel.txt');
    // Nothing still says that it may change under an adapter.
    expect(channel).not.toMatch(/unstable/i);
    expect(readFileSync(new URL('../../../../docs/channels.md', import.meta.url), 'utf8')).not.toMatch(/unstable/i);
  });
});
