// PANT-3399: the browser demo replays the real wizard. This walks `wizard.next` from the current build
// along the demo's scripted answers and compares the replies with the recording the demo ships
// (apps/operator-ui/src/demo/wizard-script.json); a wizard change fails here until the recording is
// made again with `CARDEA_DEMO_WRITE=1 npx vitest run apps/receptionist/test/demo`.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cardeaCommand } from '../../src/core/launcher.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';

const SCRIPT_PATH = fileURLToPath(new URL('../../../operator-ui/src/demo/wizard-script.json', import.meta.url));

/**
 * What the demo visitor is shown as typed, and the one choice the demo makes for them: no phone number,
 * which needs a carrier account. Every other step is answered the way the browser's main button answers it.
 */
const SCRIPTED: Record<string, string | boolean> = {
  brand: 'Example Studio',
  blurb: 'Answers the phone for a small design studio',
  'screening.fit_criteria': 'existing clients; new project enquiries',
  'reach.phone': false,
};

interface NextReply {
  next: {
    id: string;
    skipField?: string;
    stack?: unknown[];
    fields: {
      name: string;
      kind: string;
      choices?: string[];
      default?: string | boolean;
      suggested?: string | boolean;
      suggestedFrom?: string;
      silent?: boolean;
    }[];
  } | null;
  problems: unknown[];
}

interface Turn {
  answers: Record<string, string | boolean>;
  reply: unknown;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A reply without anything of this machine in it: the launcher path and the scratch home. */
function scrub(value: unknown, home: string): unknown {
  const launcher = cardeaCommand();
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'string' ? item.split(launcher).join('cardea').split(home).join('~/.cardea') : item,
    ),
  );
}

async function record(): Promise<{ scripted: Record<string, string | boolean>; turns: Turn[] }> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-demo-script-')) as HomePath;
  scratch.push(home);
  const registry = createAdapterMechanism({ env: {} }).registry;
  const services = {
    listReceptionists: async () => [],
    wizard: { registry, secretPresent: async () => false },
  } as unknown as OperationServices;
  const ctx = createOperationContext({ home, via: 'api', services });
  const answers: Record<string, string | boolean> = {};
  const turns: Turn[] = [];
  for (let turn = 0; turn < 80; turn += 1) {
    const reply = (await operations.invoke(ctx, 'wizard.next', { answers: { ...answers } })) as NextReply;
    turns.push({ answers: { ...answers }, reply: scrub(reply, home) });
    if (reply.next === null) return { scripted: SCRIPTED, turns };
    const before = { ...answers };
    let answered = false;
    for (const field of reply.next.fields) {
      if (field.kind === 'secret' || answers[field.name] !== undefined) continue;
      // As in the browser: a field made from another is asked for again once that one is typed.
      if (field.suggestedFrom !== undefined && before[field.suggestedFrom] === undefined) continue;
      // As in the browser: the main button sets a step up (or keeps the recommended set), and a field
      // starts from its suggestion, else its default; a text field left alone is empty.
      const start = (field.silent ? undefined : field.suggested) ?? field.default;
      answers[field.name] =
        field.name === reply.next.skipField
          ? reply.next.stack !== undefined
          : (SCRIPTED[field.name] ??
            start ??
            (field.kind === 'boolean' ? false : field.kind === 'choice' ? (field.choices?.[0] ?? '') : ''));
      answered = true;
    }
    if (!answered) throw new Error(`stuck at ${reply.next.id}: ${JSON.stringify(reply.problems)}`);
  }
  throw new Error('the wizard did not finish');
}

describe('the browser demo recording', () => {
  it('matches what the current wizard replies', async () => {
    const recorded = await record();
    const text = `${JSON.stringify(recorded, null, 1)}\n`;
    if (process.env.CARDEA_DEMO_WRITE === '1') writeFileSync(SCRIPT_PATH, text);
    expect(existsSync(SCRIPT_PATH), 'no recording yet: run with CARDEA_DEMO_WRITE=1').toBe(true);
    expect(
      readFileSync(SCRIPT_PATH, 'utf8'),
      'the wizard changed: record the demo again with CARDEA_DEMO_WRITE=1',
    ).toBe(text);
  });
});
