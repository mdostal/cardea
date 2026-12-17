// `cardea quarantine ...`: thin wrappers over the quarantine operations (PANT-2942, S13.7, D27).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  quarantineListOperation,
  quarantineReleaseOperation,
  quarantineShowOperation,
} from '../../operations/ops/quarantine.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the quarantine id, from cardea quarantine list' } as const;

export function registerCommands(program: Command): void {
  const quarantine = program
    .command('quarantine')
    .description('List, show and release messages triage quarantined for scam signals.');
  registerOperationCommand(quarantine, quarantineListOperation, {
    name: 'list',
    arguments: [slug],
    options: [{ flags: '--state <state>', field: 'state', description: 'filter by state: quarantined or released' }],
  });
  registerOperationCommand(quarantine, quarantineShowOperation, { name: 'show', arguments: [slug, id] });
  registerOperationCommand(quarantine, quarantineReleaseOperation, { name: 'release', arguments: [slug, id] });
}
