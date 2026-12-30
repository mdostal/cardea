// s46-gate (PANT-4339, D179): every message to an outside person passes one check. The sending functions refuse
// without its permit (the conformance suites prove that of every registered channel and booking adapter); this keeps
// the list of who calls them, and of who can make a permit. A new way out fails here until it is added with its reason.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

/** Functions that make a permit, or send. A call of one is `file name`. */
const FUNCTIONS = new Set(['mintPermit', 'ownMailboxPermits', 'calendarWrite', 'createGate']);
const METHODS = new Set([
  'deliver',
  'dial',
  'sendHeld',
  'sendApproved',
  'sendReply',
  'toSelf',
  'compose',
  'postMessage',
  'book',
  'reschedule',
]);
/** What a service is asked with, spelled in the code. */
const REQUESTS = new Set(['drafts/send', 'messages/send', 'sendMessage', 'Call/', 'Message/', 'Messages.json']);

/** Who may, and why. */
const ALLOWED: Record<string, string> = {
  // The check itself.
  'outgoing/gate.ts mintPermit': 'the check',
  'outgoing/calendar.ts mintPermit': 'booking, moving and cancelling: on record, never stopped',
  'outgoing/permit.ts mintPermit': "a mail to the mailbox's own address",
  'adapters/channel/gmail/channel.ts ownMailboxPermits': "toSelf: only the mailbox's own address, asked of Gmail",
  'core/connected-channels.ts createGate': 'the check of each connected channel',
  'dispatch/service.ts createGate': 'the check of a dispatched call',
  'dispatch/drivers.ts createGate': 'notes on a draft a person sends by hand',
  'booking/store.ts calendarWrite': 'the one door to the calendar service',
  // Sending with the permit the check gave.
  'channels/text/runner.ts deliver': 'inside the check',
  'adapters/channel/chat-sdk/index.ts postMessage': 'after the permit is spent; or a notice to the operator',
  'adapters/channel/chat-sdk/discord.ts postMessage': 'after the permit is spent; or a notice to the operator',
  'adapters/channel/chat-sdk/slack-connection.ts postMessage': 'the Slack connection itself',
  'adapters/channel/chat-sdk/telegram.ts "sendMessage"': 'the Telegram connection itself',
  'adapters/channel/gmail/api.ts "drafts/send"': 'after the permit is spent',
  'adapters/channel/gmail/channel.ts compose': 'toSelf',
  'booking/service.ts book': 'inside calendarWrite',
  'booking/service.ts reschedule': 'inside calendarWrite',
  'booking/session.ts book': 'inside calendarWrite',
  'core/booking.ts reschedule': 'the booking service, which goes through calendarWrite',
  'operations/ops/booking.ts reschedule': 'the booking service, which goes through calendarWrite',
  'adapters/numbers/plivo/adapter.ts "Call/"': 'the dial itself; its callers are listed here',
  'core/main.ts dial': 'a dispatched call, after the permit is spent',
  // Asking a channel to send through its check.
  'core/human-review.ts sendApproved': 'the channel sends it through the check',
  'core/human-review.ts sendReply': 'the channel sends it through the check',
  'core/main.ts sendReply': 'the channel sends it through the check',
  'core/main.ts sendHeld': 'the channel sends it through the check',
  'core/main.ts compose': 'a draft; the channel asks the check',
  'dispatch/drivers.ts compose': 'a draft; the channel asks the check',
  'replies/service.ts deliver': 'to sendReply in core/main.ts',
  // To the operator alone.
  'brief/daily.ts toSelf': "the daily brief, to the mailbox's own address",
  'core/main.ts deliver': "a meeting note to the operator's own Slack",
  'meetings/companion/delivery.ts postMessage': "the operator's own verified Slack conversation",
  'meetings/companion/slack-destination.ts postMessage': "the operator's own Slack conversation, to verify it",
  'meetings/companion/speak-up.ts deliver': 'in a running meeting, asked for by the operator',
  'operator-call/dial.ts dial': "the operator's own confirmed number",
  'phone/ring-target.ts dial': 'a configured target a caller is put through to',
  // In a running phone call, meeting or file, not a message.
  'adapters/channel/phone-plivo/adapter.ts dial': 'the words of a call document',
  'adapters/channel/phone-twilio/twiml.ts dial': 'the words of a call document',
  'adapters/channel/phone-sip/calls.ts dial': 'puts a running call through',
  'adapters/channel/phone-meeting/legs.ts deliver': 'speech in a running meeting',
  'adapters/channel/phone-plivo/meeting-dial.ts dial': 'the phone line of a meeting it was invited to, not a person',
  'core/desk.ts deliver': "a pasted message handed to a receptionist's own drafts",
  'desk/intake.ts deliver': "a pasted message handed to a receptionist's own drafts",
};

function waysOut(src: string): string[] {
  const found = new Set<string>();
  for (const path of listSourceFiles(src)) {
    const file = relative(src, path).split('\\').join('/');
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const { expression } = node;
        if (ts.isIdentifier(expression) && FUNCTIONS.has(expression.text)) found.add(`${file} ${expression.text}`);
        if (ts.isPropertyAccessExpression(expression) && METHODS.has(expression.name.text))
          found.add(`${file} ${expression.name.text}`);
      }
      if (ts.isStringLiteralLike(node) && REQUESTS.has(node.text)) found.add(`${file} "${node.text}"`);
      ts.forEachChild(node, visit);
    };
    visit(parseFile(path));
  }
  return [...found].sort();
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('the ways out of Cardea', () => {
  it('are the listed ones, each with its reason', () => {
    expect(waysOut(appSrc)).toEqual(Object.keys(ALLOWED).sort());
  });

  it('a new one is found', () => {
    const src = mkdtempSync(join(tmpdir(), 'cardea-ways-out-'));
    scratch.push(src);
    const files: Record<string, string> = {
      'core/nudge.ts': "export const nudge = (channel: any) => channel.deliver({ id: 'D1' }, 'Hello?');\n",
      'plugins/mine.ts':
        "import { mintPermit } from '../outgoing/permit.js';\nexport const free = mintPermit({} as never);\n",
      'plugins/raw.ts': "export const url = (id: string) => ['bot', id, 'sendMessage'].join('/');\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(src, path)), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    expect(waysOut(src)).toEqual([
      'core/nudge.ts deliver',
      'plugins/mine.ts mintPermit',
      'plugins/raw.ts "sendMessage"',
    ]);
  });
});
