// M5.45 (m5-response-rules; catalogue case 60): a change that lets a caller hear more becomes a pending
// approval over the API and MCP, whatever confirmation it carries; one that narrows is confirmed.
import { describe, expect, it } from 'vitest';
import { DEFAULT_ANSWER_RULES } from '../../src/answers/rules.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { onCleanup, settingsHome, snapshot } from './helpers.js';

const SET = 'settings.rules.set';
const prompt = { confirm: async () => true };

async function surfaces() {
  const h = await settingsHome();
  await h.run(['settings', 'set', 'studio', 'type', 'full'], prompt);
  const deps = { home: h.home, services: h.service as never };
  const approvals = createTerminalApprovals({ ...deps, ops: operations });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { ...deps, approvals }),
  });
  await app.ready();
  onCleanup(() => app.close());
  const mcp = createMcpServer(operations, { ...deps, approvals }, { scope: 'full' });
  onCleanup(() => mcp.close());
  const api = async (name: string, payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  };
  /** The text a caller must send back to confirm `input`. */
  const confirmText = (name: string, input: Record<string, unknown>) => {
    const op = operations.get(name);
    return op?.confirm?.describe(op.input.parse(input));
  };
  const answers = async () =>
    ((await h.stored('studio')).document as { response_rules: { answers?: unknown } }).response_rules.answers;
  return { h, api, mcp, approvals, answers, confirmText };
}

describe('M5.45 settings.rules.set', () => {
  it('widening needs approval, narrowing needs confirmation', async () => {
    const s = await surfaces();
    const base = { slug: 'studio', block: 'answers' };

    /** The call changes nothing on either surface and leaves one approval waiting; returns its id. */
    const pending = async (name: string, input: Record<string, unknown>): Promise<string> => {
      const before = await snapshot(s.h);
      const confirm = s.confirmText(name, input);
      const bare = await s.api(name, input);
      expect(bare.status, JSON.stringify(input)).toBe(202);
      const confirmed = await s.api(name, { ...input, confirm });
      expect(confirmed.status).toBe(202);
      const viaMcp = await s.mcp.callTool(name, { ...input, confirm });
      const { id } = bare.body.data.pending_approval;
      expect(JSON.parse(viaMcp.content[0]?.text ?? '{}').data.pending_approval.id).toBe(id);
      expect(await snapshot(s.h)).toEqual(before);
      return id;
    };

    // Creating the block, with one kind and one phrase.
    const create = await pending(SET, { ...base, sources: ['faq'], never_say: ['home address', 'discount code'] });
    expect((await s.approvals.approve(create, 'operator-example')).ok).toBe(true);
    const created = {
      ...DEFAULT_ANSWER_RULES,
      sources: ['faq'],
      never_say: ['home address', 'discount code'],
    };
    expect(await s.answers()).toEqual(created);

    // Another kind, more entries, a phrase dropped (named, or left out of a whole new list), and may_respond.
    await pending(SET, { ...base, sources: ['faq', 'offer'] });
    await pending(SET, { ...base, max_entries_per_turn: 5 });
    await pending(SET, { ...base, never_say_remove: 'Home  ADDRESS' });
    await pending(SET, { ...base, never_say: ['home address'] });
    await pending('settings.set', { slug: 'studio', key: 'response_rules.may_respond', value: 'true' });
    expect(await s.answers()).toEqual(created);

    // Narrowing: refused with no confirmation, applied with the exact text, at once.
    const narrow = { ...base, sources: [], never_say_add: 'phone number' };
    const unconfirmed = await s.api(SET, narrow);
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('confirm_required');
    expect(await s.answers()).toEqual(created);
    const applied = await s.api(SET, { ...narrow, confirm: s.confirmText(SET, narrow) });
    expect(applied.status).toBe(200);
    expect(applied.body.data).toMatchObject({ changed: true, setting: 'response_rules.answers' });
    expect(await s.answers()).toEqual({
      ...created,
      sources: [],
      never_say: ['home address', 'discount code', 'phone number'],
    });

    // The audit names the block and who asked, and holds no phrase.
    const rows = (await s.h.audit('studio')).filter((row) => row.setting_key === 'response_rules.answers');
    expect(rows.map((row) => [row.from_value, row.to_value, row.surface, row.confirmed_via])).toEqual([
      [null, null, 'cli', 'prompt'],
      [null, null, 'api', null],
    ]);
  }, 60_000);

  it('the approval is decided again on what is stored when it is applied', async () => {
    const s = await surfaces();
    const change = { slug: 'studio' as never, change: { sources: ['faq'] as const } };
    for (const by of [
      { actor: 'operator', via: 'api', typedConfirmation: true },
      { actor: 'operator', via: 'cli', confirmedVia: 'yes-flag' },
    ] as const) {
      expect(await s.h.service.setAnswerRules(s.h.home, change, by)).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/needs a person to confirm it/),
      });
    }
    expect(await s.answers()).toBeUndefined();
  });

  it('works from the command line, and says what callers hear', async () => {
    const h = await settingsHome();
    await h.run(['settings', 'set', 'studio', 'type', 'full'], prompt);
    const set = ['settings', 'rules', 'set', 'studio', 'answers'];
    const shown: string[] = [];
    const person = {
      confirm: async (text: string) => {
        shown.push(text);
        return true;
      },
    };

    // --yes does not turn answering on; a person does, reading what it opens.
    const yes = await h.run([...set, '--yes']);
    expect(yes.code).toBe(1);
    expect(yes.err).toMatch(/needs a person to confirm it in an interactive terminal/);
    const made = await h.run([...set, '--sources', 'faq,offer', '--never-say', 'home address; discount code'], person);
    expect(made.err).toBe('');
    expect(shown[0]).toContain("Callers' questions may be answered from public knowledge (faq, offer).");

    const show = await h.run(['settings', 'rules', 'show', 'studio', '--json']);
    expect(JSON.parse(show.out)).toMatchObject({
      level: 'basic',
      may_respond: false,
      answering: false,
      answers: {
        sources: ['faq', 'offer'],
        never_say: ['home address', 'discount code'],
        when_unknown: 'take_message',
      },
      next: 'cardea settings set studio level responding',
    });

    // Narrowing takes --yes; the same change again changes nothing.
    const less = await h.run([...set, '--sources', 'faq', '--max-entries-per-turn', '1', '--yes']);
    expect(less.code).toBe(0);
    expect((await h.run([...set, '--sources', 'faq', '--yes'])).out).toMatch(/changed\W+(false|no)/i);

    // Turned on, every switch shows.
    await h.run(['settings', 'set', 'studio', 'level', 'responding', '--yes']);
    await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true'], prompt);
    expect(JSON.parse((await h.run(['settings', 'rules', 'show', 'studio', '--json'])).out)).toMatchObject({
      answering: true,
      next: 'cardea knowledge public studio',
    });

    // Wrong input names the rule and changes nothing.
    const before = await snapshot(h);
    for (const [flags, problem] of [
      [['--sources', 'faq,policy'], /sources are faq, offer, info/],
      [['--max-entries-per-turn', '9'], /1 to 5/],
      [['--never-say-add', 'x'], /at least 3 letters or digits/],
    ] as const) {
      const wrong = await h.run([...set, ...flags], prompt);
      expect(wrong.code).not.toBe(0);
      expect(wrong.err).toMatch(problem);
    }
    expect((await h.run(['settings', 'rules', 'set', 'studio', 'screening'], prompt)).err).toMatch(/is answers/);
    expect(await snapshot(h)).toEqual(before);
  });
});
