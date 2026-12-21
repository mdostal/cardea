// PANT-2946 (S13.8, D16, D41, G29): the wizard's "Asking for context first" step. Enter leaves the lines for
// settings and stores nothing; "yes" asks the eight optional lines, which become the protected `context_asks`
// block from the terminal, with one audit row per line that holds none of the operator's words. Over the API, any
// line waits for a person's approval at the terminal.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { contextAsksOf } from '../../src/settings/context-asks.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup } from '../store/fixtures.js';

const OPENING = 'Thanks for writing to Northbridge Partners; one question before we book anything.';
const COMPENSATION = 'Could you share the budget or rate you have in mind?';
const CLOSING = 'With that, I will come back to you with times.';

/** Adds a receptionist from an answers file, as `cardea receptionist add --answers` does at the terminal. */
async function add(h: SettingsHome, name: string, answers: Record<string, string | boolean>) {
  const file = join(h.home, `${name}.answers`);
  writeFileSync(
    file,
    Object.entries({
      brand: 'Northbridge Desk',
      blurb: 'Consulting enquiries.',
      'recording.audio_default': false,
      ...answers,
    })
      .map(([key, value]) => `${key}: ${typeof value === 'boolean' ? String(value) : JSON.stringify(value)}`)
      .join('\n'),
  );
  return h.run(['receptionist', 'add', name, '--answers', file]);
}
const stored = async (h: SettingsHome, name: string) => (await h.stored(name)).document as Record<string, unknown>;

describe('PANT-2946 the wizard: asking for context first', () => {
  it('skipped, it stores no line and drafts no context-first ask', async () => {
    const h = await settingsHome();
    const made = await add(h, 'skipped', {});
    expect(made.err).toBe('');
    const document = await stored(h, 'skipped');
    expect(document.context_asks).toBeUndefined();
    expect(contextAsksOf(document)).toEqual({});
    const audit = (await h.audit('skipped')).map((row) => row.setting_key);
    expect(audit.filter((key) => String(key).startsWith('context_asks'))).toEqual([]);
  });

  it('written now, the lines become the protected block; the audit names each key and holds no line', async () => {
    const h = await settingsHome();
    const made = await add(h, 'asks', {
      'context_asks.now': true,
      'context_asks.opening': OPENING,
      'context_asks.compensation': COMPENSATION,
      'context_asks.closing': CLOSING,
    });
    expect(made.err).toBe('');
    const document = await stored(h, 'asks');
    expect(contextAsksOf(document)).toEqual({ opening: OPENING, compensation: COMPENSATION, closing: CLOSING });
    const rows = await h.audit('asks');
    expect(rows.map((row) => row.setting_key)).toEqual(
      expect.arrayContaining(['context_asks.opening', 'context_asks.compensation', 'context_asks.closing']),
    );
    const said = JSON.stringify(rows);
    for (const line of [OPENING, COMPENSATION, CLOSING]) expect(said).not.toContain(line);
    // The same lines read back through settings, where the operator changes them later.
    const shown = await h.run(['settings', 'show', 'asks']);
    expect(shown.out).toContain('context_asks.opening');
  });

  it('refuses a line on two lines, naming the setting, and lines it did not ask for', async () => {
    const h = await settingsHome();
    const twoLines = await add(h, 'broken', {
      'context_asks.now': true,
      'context_asks.opening': 'Thanks for writing.\nOne question first.',
    });
    expect(twoLines.code).toBe(1);
    expect(twoLines.err).toMatch(/context_asks\.opening must be 1 to 400 characters on one line/);
    const stray = await add(h, 'stray', { 'context_asks.opening': OPENING });
    expect(stray.code).toBe(1);
    expect(stray.err).toMatch(/context_asks\.opening is not a question of this setup/);
  });

  it('over the API, any line waits for a person at the terminal; none goes through', async () => {
    const h = await settingsHome();
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    onCleanup(() => app.close());
    const op = operations.get('receptionist.add');
    const base = { slug: 'a', brand: 'A', blurb: 'a' };
    expect(
      await op?.approvalRequiredWhen?.({
        ...base,
        'context_asks.now': true,
        'context_asks.scope': 'What is the work?',
      }),
    ).toBe(true);
    expect(await op?.approvalRequiredWhen?.({ ...base, 'context_asks.now': false })).toBe(false);
    const pending = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/receptionist.add',
      headers: bearer(TOKEN),
      payload: {
        slug: 'remote',
        brand: 'Northbridge Desk',
        blurb: 'Consulting enquiries.',
        'context_asks.now': true,
        'context_asks.opening': OPENING,
      },
    });
    expect(pending.statusCode).toBe(202);
    expect(JSON.stringify(pending.json())).toContain('pending_approval');
    expect(JSON.stringify(pending.json())).not.toContain(OPENING);
  });
});
