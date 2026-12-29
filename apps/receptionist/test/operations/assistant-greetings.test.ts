// PANT-3657: the greetings operations. One approval stores the whole list, nothing else writes it, ideas are checked
// by code and never kept, and a token limited to some receptionists sees only its own. Invented names only.
import type { LlmAdapter } from '@cardea/conversation';
import { LlmError } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { readGreetings } from '../../src/assistants/store.js';
import { gateApprovalRequired } from '../../src/control/approvals/gate.js';
import type { ApprovalsPort } from '../../src/control/approvals/port.js';
import {
  assistantsGreetingsSetOperation as setOp,
  assistantsGreetingsShowOperation as showOp,
  assistantsGreetingsSuggestOperation as suggestOp,
} from '../../src/operations/ops/assistant-greetings.js';
import type { OperationContext } from '../../src/operations/types.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';

const person = { confirm: async () => true };
const HI = { kind: 'hello' as const, text: 'Hi, {name} here.', on: true, use: 'phone' as const };
const WHO = { kind: 'asks_who' as const, text: 'Who is this?', on: false, use: 'phone' as const };
const ROOM = { kind: 'hello' as const, text: 'Hello all, {name} here.', on: true, use: 'meeting' as const };

async function home(): Promise<SettingsHome> {
  const h = await settingsHome();
  for (const argv of [
    ['assistants', 'set', 'ada', '--name', 'Ada', '--tone', 'Dry and quick.'],
    ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada'],
  ])
    expect((await h.run(argv, person)).err).toBe('');
  return h;
}

const answering = (value: unknown, seen: unknown[] = []): LlmAdapter =>
  ({
    id: 'llm.fake',
    generate: async (req: unknown) => {
      seen.push(req);
      if (value instanceof Error) throw value;
      return { value, usage: {} };
    },
  }) as unknown as LlmAdapter;

const context = (h: SettingsHome, over: Partial<OperationContext> = {}, llm?: LlmAdapter): OperationContext =>
  ({
    home: h.home,
    via: 'api',
    services: { ownModel: async () => (llm === undefined ? undefined : { llm, close: async () => undefined }) },
    ...over,
  }) as unknown as OperationContext;

describe('assistants.greetings.set', () => {
  it('stores the whole list with its switches, from the terminal', async () => {
    const h = await home();
    const run = await h.run(
      [
        ...['assistants', 'greetings', 'set', 'ada', '--line', 'hello=Hi, {name} here.'],
        ...['--line', 'asks_who:off=Who is this?', '--line', 'hello@meeting=Hello all, {name} here.'],
        ...['--kind-off', 'extra'],
      ],
      person,
    );
    expect(run.err).toBe('');
    expect(await showOp.handler(context(h), { assistant: slug('ada') })).toEqual({
      assistant: slug('ada'),
      lines: [
        { ...HI, problem: null },
        { ...WHO, problem: null },
        { ...ROOM, problem: null },
      ],
      off: ['extra'],
    });
    const bad = await h.run(['assistants', 'greetings', 'set', 'ada', '--line', 'hello=Hello there.'], person);
    expect(bad.err).toContain('Line 1 (hello) has no {name}');
    // Asked, not confirmed: nothing changes.
    await h.run(['assistants', 'greetings', 'set', 'ada'], { confirm: async () => false });
    expect((await readGreetings(h.home, 'ada')).greetings?.lines).toHaveLength(3);
  });

  it('is one approval for the whole list, and says what is in it, off and taken out', async () => {
    const h = await home();
    await setOp.handler(context(h), { assistant: slug('ada'), lines: [HI], off: [] });
    const input = setOp.input.parse({
      assistant: slug('ada'),
      lines: [
        WHO,
        { kind: 'hello', text: '{name} speaking.', use: 'both' },
        { kind: 'extra', text: 'Good day.', use: 'meeting' },
      ],
      off: ['extra'],
    });
    const asked: unknown[] = [];
    const approvals = {
      request: async (entry: { summary: string }) => {
        asked.push(entry);
        return { id: 'a1', summary: entry.summary, expiresAt: 0 };
      },
    } as unknown as ApprovalsPort;
    const check = { home: h.home, services: context(h).services };
    await gateApprovalRequired({ op: setOp, input, surface: 'api', approvals, check } as never);
    expect(asked).toHaveLength(1);
    expect(await setOp.approvalSummary?.(input, check)).toBe('Ada: new greetings, 3 lines, 2 of them switched off');
    expect(await setOp.approvalDetails?.(input, check)).toEqual([
      'Asks who is calling, on the phone (switched off): "Who is this?"',
      'Hello, on the phone and in meetings: "{name} speaking."',
      'Extra line, in meetings (switched off): "Good day."',
      'Never said: every line under Extra line',
      'Taken out: "Hi, {name} here."',
    ]);
    // Still the old list until somebody says yes.
    expect((await readGreetings(h.home, 'ada')).greetings?.lines).toEqual([HI]);
    expect(await setOp.precheck?.(check, { ...input, assistant: slug('nobody') })).toBe(
      'There is no assistant nobody.',
    );
  });

  it('is untouched when the assistant is saved by anything else, an older client included', async () => {
    const h = await home();
    await setOp.handler(context(h), { assistant: slug('ada'), lines: [HI, WHO], off: ['extra'] });
    // Customize, Wear this and setup by talking all send `assistants.set`; an older client knows nothing of greetings.
    expect((await h.run(['assistants', 'set', 'ada', '--name', 'Adah'], person)).err).toBe('');
    expect((await h.run(['assistants', 'face', 'ada', 'picture'], person)).err).toBe('');
    expect((await readGreetings(h.home, 'ada')).greetings).toEqual({ lines: [HI, WHO], off: ['extra'] });
  });

  it('refuses a token limited to some receptionists', async () => {
    const h = await home();
    await expect(
      setOp.handler(context(h, { receptionists: ['studio'] as never }), {
        assistant: slug('ada'),
        lines: [HI],
        off: [],
      }),
    ).rejects.toThrow(/assistants.greetings.set/);
  });
});

describe('assistants.greetings.suggest', () => {
  const IDEAS = {
    hello: ['{name} here, unfortunately for both of us.', 'Hello, I am your assistant {name}.', 'Hi, {name} here.'],
    extra: ['Tea is on.', "I'll sort it out for you."],
    asks_who: ['Who dares?', 'who dares?'],
    offers_help: ['What broke?', 'What now?', 'What is it?', 'What else?', 'What more?'],
  };

  it('gives lines in its manner, drops what breaks a rule or is there already, and keeps nothing', async () => {
    const h = await home();
    await setOp.handler(context(h), { assistant: slug('ada'), lines: [HI], off: [] });
    const seen: { input: { rules: { text: string }; context: unknown } }[] = [];
    const out = await suggestOp.handler(context(h, {}, answering(IDEAS, seen as unknown[])), {
      assistant: slug('ada'),
    });
    expect(out).toEqual({
      assistant: slug('ada'),
      ideas: [
        { kind: 'hello', text: '{name} here, unfortunately for both of us.' },
        { kind: 'extra', text: 'Tea is on.' },
        { kind: 'asks_who', text: 'Who dares?' },
        ...['What broke?', 'What now?', 'What is it?', 'What else?'].map((text) => ({ kind: 'offers_help', text })),
      ],
      left_out: 2,
      in_its_manner: true,
    });
    // The manner is data beside the rules, never among them.
    expect(seen[0]?.input.rules.text).not.toContain('Dry and quick');
    expect(JSON.stringify(seen[0]?.input)).toContain('Dry and quick');
    expect((await readGreetings(h.home, 'ada')).greetings?.lines).toEqual([HI]);
  });

  it('says why there are no ideas', async () => {
    const h = await home();
    const ask = (ctx: OperationContext, assistant = 'ada') => suggestOp.handler(ctx, { assistant: slug(assistant) });
    await expect(ask(context(h))).rejects.toThrow(/cannot be opened/);
    await expect(ask(context(h, {}, answering(new LlmError('timeout', true, 'x'))))).rejects.toThrow(/in time/);
    await expect(ask(context(h, {}, answering({ hello: 1 })))).rejects.toThrow(/could not be read/);
    expect((await h.run(['assistants', 'set', 'spare', '--name', 'Spare'], person)).err).toBe('');
    await expect(ask(context(h), 'spare')).rejects.toThrow(/No receptionist uses this assistant/);
    // A limited token is told the same of an assistant it may not see and of one that is not there.
    const limited = context(h, { receptionists: ['studio'] as never });
    await expect(ask(limited, 'spare')).rejects.toThrow('There is no assistant spare.');
    await expect(showOp.handler(limited, { assistant: slug('nobody') })).rejects.toThrow(
      'There is no assistant nobody.',
    );
    expect((await showOp.handler(limited, { assistant: slug('ada') })).lines).toEqual([]);
  });
});
