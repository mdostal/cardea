// M5.89: a document that names a command Cardea does not have fails the docs check.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCommands, commandsIn } from '../../scripts/docs-check.mjs';

const root = mkdtempSync(join(tmpdir(), 'cardea-docs-commands-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function program(): Command {
  const cardea = new Command('cardea');
  const contacts = cardea.command('contacts');
  contacts.command('show');
  cardea.command('talk');
  return cardea;
}

describe('docs-check commands (M5.89)', () => {
  it('reads commands from code, not from prose', () => {
    const text = [
      'A cardea install can hold several; run `cardea contacts show <slug>` or `cardea talk studio`.',
      '```sh',
      'cardea contacts forget studio   # cardea never does this',
      'docker exec cardea cardea talk studio',
      '{ yes; } | cardea init --yes',
      '```',
      'See `cardea.db` and `/opt/cardea data`.',
    ].join('\n');
    expect(commandsIn(text)).toEqual([
      ['contacts', 'forget', 'studio'],
      ['talk', 'studio'],
      ['init'],
      ['contacts', 'show'],
      ['talk', 'studio'],
    ]);
  });

  it('names the file and the command that does not exist', () => {
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'README.md'), '`cardea contacts`, `cardea contacts show studio`, `cardea talk studio`\n');
    expect(checkCommands(root, program())).toEqual([]);
    writeFileSync(join(root, 'docs', 'old.md'), 'Run `cardea contacts erase studio`, then `cardea chat`.\n');
    expect(checkCommands(root, program())).toEqual([
      'unknown command: docs/old.md: "cardea contacts erase studio"',
      'unknown command: docs/old.md: "cardea chat"',
    ]);
  });
});
