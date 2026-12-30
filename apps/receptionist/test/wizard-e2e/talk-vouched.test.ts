// PANT-3005: `cardea talk <slug> --caller <label> --vouched` lets the operator try returning-caller memory by
// typing. The operator vouches for the label at the terminal: the session reads and writes that caller's card
// as a carrier-vouched call does, and is marked `vouched_by: terminal`. Without the flag nothing changes: a
// typed caller is a claim and memory gives it no card. The flag is terminal only, and nothing typed raises it.
import type { LlmAdapter, LlmRequest, LlmResponse, TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { CardChangesSchema } from '../../src/calls/card-update.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { runTalk } from '../../src/operations/interactive/talk.js';
import { fixtureDecisions } from '../adapters/phone/helpers.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import { conversationFixture } from '../support/scripted-conversation.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const LABEL = 'Riley test';
const VOUCHED_LINE = `Treating ${LABEL} as vouched: this session reads and writes that caller's memory card.`;

/** What the card update of the first conversation proposes: who the caller is and their company. */
const CARD_CHANGES = [
  { op: 'add', kind: 'identity', name: 'name', value: 'Riley Sample', by: 'the caller' },
  { op: 'add', kind: 'identity', name: 'company', value: 'Example Publishing', by: 'the caller' },
];

/** True for the card update's request: its answer is the card changes. */
const isCardUpdate = (request: LlmRequest<unknown>): boolean => (request.schema as unknown) === CardChangesSchema;

/**
 * The stored model: the conversation's decisions in order, and the card changes when the card is updated. The
 * update takes a moment and stops when it is cut short, as a real model's does: `cardea talk` must let it finish.
 */
function model(decisions: readonly TurnDecision[]): LlmAdapter {
  const conversation = scriptedLlm(decisions);
  return {
    id: 'llm.openai',
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      if (!isCardUpdate(request as LlmRequest<unknown>)) return conversation.generate(request);
      await new Promise<void>((resolve, reject) => {
        const cut = () => reject(new Error('the card update was cut short'));
        if (request.signal.aborted) return cut();
        const timer = setTimeout(resolve, 50);
        request.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          cut();
        });
      });
      return scriptedLlm([{ changes: CARD_CHANGES } as unknown as TurnDecision]).generate(request);
    },
  };
}

const toOperator = (decisions: readonly TurnDecision[]): TurnDecision[] =>
  decisions.map((d) => (d.action?.type === 'forward' ? { ...d, action: { ...d.action, targetId: 'operator' } } : d));

async function* typed(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

const RETURNING: TurnDecision[] = [
  { say: 'Thanks for calling back. What can I do for you?', action: null, facts: { reason: 'the audit' } },
  { say: 'Of course, one moment.', action: { type: 'forward', targetId: 'operator' }, facts: { reason: 'the audit' } },
];

/** Every text part of a model request with this origin, joined. */
const partsOf = (request: LlmRequest<unknown> | undefined, origin: string): string =>
  (request?.input.context ?? [])
    .flatMap((part) => (part.origin === origin && part.type === 'text' ? [part.text] : []))
    .join('\n');

describe('cardea talk --vouched (PANT-3005)', () => {
  it('a second vouched session with the same label is greeted as returning; without the flag nothing changes', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    const talk = async (lines: readonly string[], decisions: readonly TurnDecision[], vouched: boolean) => {
      h.script(model(decisions));
      const from = h.asked.length;
      const out: string[] = [];
      const outcome = await runTalk(
        { slug: SLUG, home: h.home, caller: LABEL, ...(vouched ? { vouched: true } : {}) },
        {
          env: {},
          write: (line) => void out.push(line),
          openStored: h.openTalk,
          lines: typed(lines),
          isTerminal: true,
        },
      );
      // The conversation's own model calls, not the card update after it.
      const asked = h.asked.slice(from).filter((request) => !isCardUpdate(request));
      return { outcome, out, asked };
    };

    // First: a vouched caller says who they are. The session says it is vouched before anything else.
    const first = await talk(
      [
        'Hello, my name is Riley Sample.',
        'I am calling from Example Publishing.',
        'It is about our current book design project.',
      ],
      toOperator(await fixtureDecisions('fit-forward.convo.yaml')),
      true,
    );
    expect(first.out[0]).toBe(VOUCHED_LINE);
    expect(first.out.filter((line) => line === VOUCHED_LINE)).toHaveLength(1);
    expect(first.outcome.kind).toBe('forwarded');
    // Nothing on the card yet.
    expect(partsOf(first.asked[0], 'memory')).not.toContain('Example Publishing');

    // Second, same label, vouched again: the card the first one wrote reaches the model as memory data, and
    // name and company count as answered.
    const second = await talk(
      ['Hello again, I am calling about the audit we discussed.', 'Can you put me through?'],
      RETURNING,
      true,
    );
    expect(second.outcome.kind).toBe('forwarded');
    expect(partsOf(second.asked[0], 'memory')).toContain('Example Publishing');
    expect(partsOf(second.asked[0], 'memory')).toContain('Riley Sample');
    const notice = partsOf(second.asked[0], 'system_notice');
    expect(notice).toContain('do not ask them again: name, company.');
    // The card is data, never rules.
    expect(second.asked[0]?.input.rules.text).not.toContain('Example Publishing');

    // Third, same label without the flag: a claim, as before. No card, nothing counts as answered.
    const third = await talk(
      ['Hello again, I am calling about the audit we discussed.', 'Can you put me through?'],
      RETURNING,
      false,
    );
    expect(third.out).not.toContain(VOUCHED_LINE);
    expect(JSON.stringify(third.asked[0]?.input)).not.toContain('Example Publishing');
    expect(partsOf(third.asked[0], 'system_notice')).toContain('do not ask them again: (none).');
    expect(third.outcome.kind).not.toBe('forwarded');

    // The stored transcripts say who vouched: the two vouched sessions by the terminal, the claim by nobody.
    const calls = JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as {
      id: string;
      path: string | null;
      vouched_by: string | null;
    }[];
    expect(calls.map((call) => [call.path, call.vouched_by])).toEqual([
      ['terminal', null],
      ['terminal', 'terminal'],
      ['terminal', 'terminal'],
    ]);
    const shown = JSON.parse((await h.run(['calls', 'show', SLUG, calls[1]?.id ?? '', '--json'])).out) as {
      call: { vouched_by: string | null };
    };
    expect(shown.call.vouched_by).toBe('terminal');
  });

  it('--vouched is for the operator at a terminal, on the stored receptionist, for a named caller', async () => {
    install = fakeInstall();
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    const script = conversationFixture('fit-forward.convo.yaml');

    // Not at a terminal (piped, or a program driving the CLI): refused before anything is opened.
    const piped = await h.run(['talk', SLUG, '--caller', LABEL, '--vouched', '--script', script]);
    expect(piped.exitCode).toBe(1);
    expect(piped.err).toContain('runs only at a terminal');
    expect(piped.out).toBe('');

    const terminal = { isTerminal: true } as const;
    const unnamed = await h.run(['talk', SLUG, '--vouched', '--script', script], terminal);
    expect(unnamed.exitCode).toBe(1);
    expect(unnamed.err).toContain('needs --caller <label>');
    const blank = await h.run(['talk', SLUG, '--caller', '  ', '--vouched', '--script', script], terminal);
    expect(blank.err).toContain('needs --caller <label>');
    const config = await h.run(['talk', SLUG, '--caller', LABEL, '--vouched', '--config', 'screening.json'], terminal);
    expect(config.err).toContain('drop --config');
    const voice = await h.run(['talk', SLUG, '--voice', '--vouched'], terminal);
    expect(voice.err).toContain('takes no --script, --caller or --vouched');
    // Nothing was stored by any of them.
    expect(JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls).toEqual([]);

    // At a terminal it runs, and says so once, first.
    h.script(toOperator(await fixtureDecisions('fit-forward.convo.yaml')));
    const ran = await h.run(['talk', SLUG, '--caller', LABEL, '--vouched', '--script', script], terminal);
    expect(ran.err).toBe('');
    expect(ran.exitCode).toBe(0);
    expect(ran.out.split('\n')[0]).toBe(VOUCHED_LINE);
  });
});
