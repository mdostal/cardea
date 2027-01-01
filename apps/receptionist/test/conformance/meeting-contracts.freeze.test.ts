// J3.122: the contracts of the meetings epic are frozen after three joiners and three calendars were
// built against them. A change of one is a decision: it changes a committed file that a reviewer reads.
// To make one, run this file with `-u` and say in the pull request what every adapter has to do about it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as calendar from '../../src/contracts/calendar.js';
import * as meeting from '../../src/contracts/meeting.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { operations } from '../../src/operations/index.js';

const jsonOf = (schema: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(schema, { io, unrepresentable: 'any' });

/** Every schema and every list a contract module exports, by its name. */
function dataOf(module: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(module).flatMap(([name, value]) => {
    if (value instanceof z.ZodType) return [[name, jsonOf(value, 'input')] as const];
    if (value instanceof RegExp) return [[name, String(value)] as const];
    return typeof value === 'function' ? [] : [[name, value] as const];
  });
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The types of a contract as they are written, without their comments: what no schema can hold. */
function typesOf(file: string): string {
  const source = readFileSync(new URL(`../../src/contracts/${file}`, import.meta.url), 'utf8')
    .replace(/\/\*\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const interfaces = source.match(/^export interface [\s\S]*?^\}$/gm) ?? [];
  const types = (source.match(/^export type .*;$/gm) ?? []).filter((one) => !one.includes('z.infer<'));
  const methods = source.match(/^\s*\w+: fn<[\s\S]*?>\(\)(?:\.optional\(\))?,$/gm) ?? [];
  return `${[...interfaces, ...types, ...methods.map((one) => one.trim())]
    .map((one) => one.replace(/\n\s*\n/g, '\n'))
    .join('\n\n')}\n`;
}

const frozen = (name: string) => `./frozen/${name}`;
const text = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe('the contracts of the meetings epic (J3.122)', () => {
  it('contracts are frozen', async () => {
    await expect(text(dataOf(meeting))).toMatchFileSnapshot(frozen('meeting-join.schemas.txt'));
    await expect(typesOf('meeting.ts')).toMatchFileSnapshot(frozen('meeting-join.types.txt'));
    await expect(text(dataOf(calendar))).toMatchFileSnapshot(frozen('calendar.schemas.txt'));
    await expect(typesOf('calendar.ts')).toMatchFileSnapshot(frozen('calendar.types.txt'));

    const ours = operations.operations.filter(({ name }) => name.startsWith('meetings.'));
    const shape = ours
      .map((one) => ({
        name: one.name,
        surfaces: one.surfaces,
        scopes: one.scopes,
        mutates: one.mutates,
        approval: one.class === 'approval_required' || one.approvalRequiredWhen !== undefined,
        confirmed: one.confirm !== undefined,
        input: jsonOf(one.input, 'input'),
        output: jsonOf(one.output, 'output'),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    await expect(text(shape)).toMatchFileSnapshot(frozen('meetings-operations.txt'));

    // Off MCP are declining, posting an intro (PANT-2766; refusing one posts nothing, PANT-3396), leaving and opening (D52), and starting a
    // local capture, whose notice an AI client cannot claim (PANT-2762, D97). Asking the sitting-in assistant to ask
    // the room, or to say a line, puts the operator's words in a meeting (s18-operator-replies, PANT-3350); so does
    // the yes to a room line (s18-speak-up, PANT-3352).
    const kept = EXCLUSIONS.filter(({ name }) => name.startsWith('meetings.'));
    expect(kept.map(({ name, cli, api, mcp }) => ({ name, cli, api, mcp }))).toEqual(
      [
        'meetings.admit',
        'meetings.decline',
        'meetings.intro.approve',
        'meetings.companion.reply.ask',
        'meetings.companion.reply.say',
        'meetings.companion.room_line.approve',
        'meetings.capture.start',
        'meetings.leave',
        'meetings.yours.unsend',
        'meetings.open',
      ].map((name) => ({
        name,
        cli: true,
        api: true,
        mcp: false,
      })),
    );
    expect(ours.filter(({ surfaces }) => !surfaces.cli || !surfaces.api)).toEqual([]);
    expect(
      ours
        .filter(({ surfaces }) => !surfaces.mcp)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(kept.map(({ name }) => name).sort());
  });
});
