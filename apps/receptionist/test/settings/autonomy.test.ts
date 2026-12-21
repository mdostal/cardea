// PANT-2940 (S13.2b, D88, plan G2): `autonomy.<connection>` is what a Gmail connection may do on its
// own. A move toward more autonomy is protected (D41): over the API and MCP it is only a pending
// approval until a person approves it at the terminal; at the CLI it needs the person at the prompt.
// A move back is not. The mode never widens the other switches: anything past observe-only also
// needs the guests audience and a receptionist that may respond.
import { describe, expect, it } from 'vitest';
import {
  autonomyConnectionOf,
  effectiveAutonomy,
  NOTHING_PROMOTED,
  parseAutonomy,
  sendsOnApproval,
  sendsUnapproved,
} from '../../src/channels/autonomy.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { mailMayLeave } from '../../src/core/outbound-mail.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { CLIENTS_LINK, examplePolicy, INSIDERS_LINK, OUTSIDERS_LINK } from '../policy/support.js';
import { slug } from '../store/fixtures.js';
import { settings as gmailSettings } from '../support/fake-gmail.js';
import { CLI, settingsHome } from './helpers.js';

const PERSON = { ...CLI, confirmedVia: 'prompt' as const };

describe('PANT-2940 autonomy modes', () => {
  it('reads the modes and the keys, and holds every mode past observe-only behind the other switches', () => {
    expect(parseAutonomy('approve-before-send')).toBe('approve_before_send');
    expect(parseAutonomy(' Auto_Screen ')).toBe('auto_screen');
    expect(parseAutonomy('send-everything')).toBeUndefined();
    expect(autonomyConnectionOf('autonomy.channel.gmail')).toBe('channel.gmail');
    expect(autonomyConnectionOf('autonomy.channel.gmail:work')).toBe('channel.gmail:work');
    expect(autonomyConnectionOf('autonomy.channel.gmail:Work')).toBeUndefined();
    expect(autonomyConnectionOf('replies.hold.channel.gmail')).toBeUndefined();

    // Stored before modes existed: drafts only once it serves guests.
    expect(effectiveAutonomy({ audience: 'operator_only' }, true)).toEqual({ mode: 'observe_only' });
    expect(effectiveAutonomy({ audience: 'guests' }, true)).toEqual({ mode: 'draft_only' });
    // The audience and the receptionist's own switches hold it at observe-only.
    expect(effectiveAutonomy({ audience: 'operator_only', autonomy: 'approve_before_send' }, true)).toEqual({
      mode: 'observe_only',
      heldBy: 'operator_only',
    });
    expect(effectiveAutonomy({ audience: 'guests', autonomy: 'auto_screen' }, false)).toEqual({
      mode: 'observe_only',
      heldBy: 'not_responding',
    });
    expect(effectiveAutonomy({ audience: 'guests', autonomy: 'approve_before_send' }, true)).toEqual({
      mode: 'approve_before_send',
    });
    expect(sendsOnApproval('draft_only')).toBe(false);
    expect(sendsOnApproval('auto_screen')).toBe(true);
    // Earned trust is S13.9's: nothing is sent unapproved in this version, even under auto-screen.
    expect(sendsUnapproved('auto_screen', { route: 'escalate_or_book', kind: 'booking' }, NOTHING_PROMOTED)).toBe(
      false,
    );
  });

  it('a move from draft-only to approve-before-send over the API or MCP is a pending approval until approved at the terminal', async () => {
    const h = await settingsHome();
    const studio = slug('studio');
    const connected = await h.service.setChannel(
      h.home,
      { slug: studio, adapter: 'channel.gmail', change: { kind: 'connect', settings: { ...gmailSettings } } },
      PERSON,
    );
    expect(connected).toMatchObject({ ok: true, changed: true });
    const row = async () =>
      (
        (await h.service.showSettings(h.home, studio)) as { settings: { setting: string; value: unknown }[] }
      ).settings.find((r) => r.setting === 'autonomy.channel.gmail')?.value;
    const stored = async () =>
      ((await h.stored('studio')).document as { channels: { autonomy?: string }[] }).channels[0]?.autonomy;
    // A new connection observes.
    expect(await row()).toBe('observe_only');

    // Raising needs the person at the prompt; a script cannot.
    expect(
      await h.service.setSetting(h.home, { slug: studio, key: 'autonomy.channel.gmail', value: 'draft_only' }, CLI),
    ).toMatchObject({
      ok: false,
    });
    expect(
      await h.service.setSetting(h.home, { slug: studio, key: 'autonomy.channel.gmail', value: 'draft-only' }, PERSON),
    ).toMatchObject({ ok: true, changed: true });
    expect(await stored()).toBe('draft_only');
    // At the terminal the command asks the person, then changes it.
    const typed = await h.run(['settings', 'set', 'studio', 'autonomy.channel.gmail', 'approve_before_send'], {
      confirm: async () => true,
      isTerminal: true,
    });
    expect(typed.code).toBe(0);
    expect(await stored()).toBe('approve_before_send');
    const scripted = await h.run(['settings', 'set', 'studio', 'autonomy.channel.gmail', 'auto_screen', '--yes'], {
      confirm: async () => true,
      isTerminal: false,
    });
    expect(scripted.code).not.toBe(0);
    expect(await stored()).toBe('approve_before_send');
    expect(
      await h.service.setSetting(h.home, { slug: studio, key: 'autonomy.channel.gmail', value: 'draft_only' }, CLI),
    ).toMatchObject({ ok: true, changed: true });
    // It serves the operator only and the receptionist may not respond: shown as held at observe-only.
    expect(await row()).toBe('draft_only (observe_only until the channel serves guests)');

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
    const mcp = createMcpServer(
      operations,
      { home: h.home, services: h.service as never, approvals },
      { scope: 'full' },
    );
    const api = (value: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/operations/settings.set',
        headers: bearer(TOKEN),
        payload: { slug: 'studio', key: 'autonomy.channel.gmail', value },
      });

    const pending = await api('approve_before_send');
    expect(pending.statusCode).toBe(202);
    const { id, summary } = (pending.json() as { data: { pending_approval: { id: string; summary: string } } }).data
      .pending_approval;
    expect(summary).toContain('send each one you approve');
    const viaMcp = await mcp.callTool('settings.set', {
      slug: 'studio',
      key: 'autonomy.channel.gmail',
      value: 'approve_before_send',
    });
    expect(JSON.parse(viaMcp.content[0]?.text ?? '{}')).toMatchObject({ data: { pending_approval: { id } } });
    // Nothing changed until a person approves it.
    expect(await stored()).toBe('draft_only');
    expect(await approvals.approve(id, 'operator-example')).toMatchObject({ ok: true });
    expect(await stored()).toBe('approve_before_send');
    const audit = await h.audit('studio');
    expect(
      audit
        .filter((a) => a.setting_key === 'channels.autonomy')
        .map((a) => [a.from_value, a.to_value, a.surface, a.confirmed_via]),
    ).toEqual([
      ['observe_only', 'draft_only', 'cli', 'prompt'],
      ['draft_only', 'approve_before_send', 'cli', 'prompt'],
      ['approve_before_send', 'draft_only', 'cli', null],
      ['draft_only', 'approve_before_send', 'cli', 'prompt'],
    ]);

    // A move back to less autonomy is no approval over the API: a confirmation of what it does.
    const asked = await api('draft_only');
    expect(asked.statusCode).toBe(409);
    const confirm = `Let channel.gmail of studio draft replies and hold them; it never sends one (autonomy.channel.gmail draft_only).`;
    expect(asked.json()).toMatchObject({ error: { code: 'confirm_required' } });
    const back = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'autonomy.channel.gmail', value: 'draft_only', confirm },
    });
    expect(back.statusCode).toBe(200);
    expect(await stored()).toBe('draft_only');
    // A mode that is not one, and a connection that is not there, are refused by name.
    expect(
      await h.service.setSetting(h.home, { slug: studio, key: 'autonomy.channel.gmail', value: 'send_all' }, PERSON),
    ).toMatchObject({
      ok: false,
      reason: 'autonomy.channel.gmail must be observe_only, draft_only, approve_before_send, auto_screen',
    });
    const elsewhere = await h.service.setSetting(
      h.home,
      { slug: studio, key: 'autonomy.channel.gmail:work', value: 'observe_only' },
      PERSON,
    );
    expect(elsewhere).toMatchObject({
      ok: false,
      reason: expect.stringContaining('channel.gmail:work is not connected'),
    });
    await app.close();
  });

  it('the leak guard on outgoing mail refuses a page above the lowest recipient’s tier', async () => {
    const policy = examplePolicy();
    const refused: unknown[] = [];
    const store = { get: async () => undefined } as never;
    const check = (text: string) =>
      mailMayLeave({
        policy,
        store,
        text,
        recipients: [{ kind: 'mail', address: 'dana@northbridge-partners.example' }],
        refused: (r) => void refused.push(r),
      });
    expect(await check(`Book any time at ${OUTSIDERS_LINK}.`)).toBe(true);
    expect(await check(`Book any time at ${INSIDERS_LINK} or ${CLIENTS_LINK}.`)).toBe(false);
    expect(refused).toEqual([
      { severity: 1, surface: 'reply', recipientTier: 'outsiders', linkTier: 'clients', links: 1 },
      { severity: 1, surface: 'reply', recipientTier: 'outsiders', linkTier: 'insiders', links: 1 },
    ]);
    // With no policy imported there is no tier page to keep back.
    expect(
      await mailMayLeave({ policy: undefined, store, text: INSIDERS_LINK, recipients: [], refused: () => {} }),
    ).toBe(true);
  });
});
