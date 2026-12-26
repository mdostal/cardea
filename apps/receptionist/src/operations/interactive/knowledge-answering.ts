// The last step of `cardea knowledge approve` at the terminal (PANT-3284): entries are heard only when
// answering is on, so the person who just approved them is asked about it once, with what it changes.
import { parseSlug } from '../../store/slug.js';
import type { CommandSpec } from '../commander.js';
import { createOperationContext } from '../context.js';
import { answeringText, factReader, switchOnAnswering } from '../ops/knowledge-answering.js';

export const offerAnswering: NonNullable<CommandSpec['after']> = async ({ runtime, home, output }) => {
  const { receptionist, answering } = output as { receptionist: string; answering: boolean };
  const slug = parseSlug(receptionist);
  if (answering || !slug.ok || runtime.isTerminal !== true || runtime.ask === undefined) return;
  const reader = await factReader({ home, services: runtime.services }, slug.slug);
  if (reader === undefined || reader.whyNot !== undefined) {
    runtime.stdout(`Answering stays off: ${reader?.whyNot ?? 'its settings cannot be read.'}\n`);
    return;
  }
  const answer = await runtime.ask(`${answeringText(slug.slug)} Type yes to switch it on: `);
  if (answer.trim().toLowerCase() !== 'yes') {
    runtime.stdout(`Answering stays off. See cardea settings rules show ${slug.slug}.\n`);
    return;
  }
  const ctx = createOperationContext({ home, via: 'cli', services: runtime.services, confirmedVia: 'prompt' });
  const on = await switchOnAnswering(ctx, slug.slug);
  runtime.stdout(on ? 'Answering is on.\n' : `Answering is still off; see cardea settings rules show ${slug.slug}.\n`);
};
