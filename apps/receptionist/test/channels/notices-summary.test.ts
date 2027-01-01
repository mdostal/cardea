// C4.26: the caller's text in a notice is opt-in through the protected `notices.include_summary`
// (channels plan 4.3, 4.9): over the API it only creates a pending approval; once a person approves it
// the notice carries the summary as one plain line of at most 500 characters. A `notify` that throws
// changes nothing and is logged without any text.
import { afterEach, describe, expect, it } from 'vitest';
import { NOTICE_SUMMARY_MAX } from '../../src/channels/notices.js';
import { channelsHome } from './harness.js';
import { noticesOver } from './notices-support.js';

const OPS = 'channel.test-ops';
const DOWN = 'channel.test-down';
/** A long caller summary with a line break, a control character and bidi overrides. */
const LONG = `Please call back.\nIt is about\u0007 the \u202Eestimate\u202C. ${'More detail. '.repeat(60)}`;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const includeSummary = async (h: Awaited<ReturnType<typeof channelsHome>>) =>
  ((await h.stored('studio')).document as { notices?: { include_summary: boolean } }).notices?.include_summary;

describe('C4.26 notice summaries', () => {
  it('summaries are opt-in and failures are harmless', async () => {
    const h = await channelsHome([{ id: OPS }, { id: DOWN, opts: { notifyThrows: true } }]);
    const n = noticesOver(h, LONG);
    close = async () => {
      n.dispatcher.close();
      await h.close();
    };
    for (const id of [OPS, DOWN]) {
      expect((await h.run(['channels', 'connect', 'studio', id], h.person)).code).toBe(0);
    }
    await h.connected.sync();

    // Over the API turning the summary on only creates a pending approval.
    const pending = await h.api('settings.set', { slug: 'studio', key: 'notices.include_summary', value: 'true' });
    expect(pending.statusCode).toBe(202);
    const approvalId = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    expect(await includeSummary(h)).not.toBe(true);
    n.messageTaken('call-0001');
    await n.dispatcher.settled();
    expect(h.probes.get(OPS)?.notices[0]?.text).not.toContain('Summary:');
    expect(n.summaryReads).toEqual([]);

    // A person approves it in the terminal.
    const approved = await h.run(['approve', approvalId], h.person);
    expect(approved.err).toBe('');
    expect(approved.code).toBe(0);
    expect(await includeSummary(h)).toBe(true);

    const ended = n.messageTaken('call-0002');
    const before = structuredClone(ended);
    const stats = n.bus.stats();
    await n.dispatcher.settled();
    const notices = h.probes.get(OPS)?.notices ?? [];
    expect(notices).toHaveLength(2);
    const text = notices[1]?.text ?? '';
    const [head, link, summaryLine, ...rest] = text.split('\n');
    expect(head).toBe(`A message was taken on phone at ${ended.at}.`);
    expect(link).toBe('http://127.0.0.1:4100/ui/messages');
    expect(rest).toEqual([]);
    // Each run of control or bidi characters becomes one space: one plain line.
    expect(summaryLine?.startsWith('Summary: Please call back. It is about  the  estimate . More detail.')).toBe(true);
    const summary = (summaryLine ?? '').slice('Summary: '.length);
    expect(Array.from(summary)).toHaveLength(NOTICE_SUMMARY_MAX);
    expect(summary.endsWith('…')).toBe(true);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting none survive.
    expect(summary).not.toMatch(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E]/);
    expect(n.summaryReads).toEqual(['msg-call-0002']);

    // The channel whose notify throws: logged with the error's name only; the outcome is unchanged.
    expect(h.probes.get(DOWN)?.notices).toEqual([]);
    const failures = n.warnings.filter((w) => w.fields.channel === DOWN);
    expect(failures).toHaveLength(2);
    for (const failure of failures) {
      expect(failure).toEqual({
        fields: { receptionist: 'studio', channel: DOWN, error: 'Error' },
        message: 'notice not sent',
      });
      expect(JSON.stringify(failure)).not.toMatch(/Please call back|More detail|test chat service is down/);
    }
    expect(ended).toEqual(before);
    expect(n.bus.stats()).toEqual(stats);
    expect(n.bus.stats().listenerErrors).toBe(0);
  });
});
