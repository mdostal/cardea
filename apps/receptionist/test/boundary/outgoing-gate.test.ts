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
const REQUESTS = new Set([
  'drafts/send',
  'messages/send',
  'sendMessage',
  'chat.postMessage',
  'chat.scheduleMessage',
  'Call/',
  'Message/',
  'Calls.json',
  'Messages.json',
]);

/** What takes a permit without sending: spending it, and the check's own list of them. */
const SPENDS = new Set(['handOver', 'get', 'set']);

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
  'adapters/channel/gmail/api.ts "messages/send"': 'after the permit is spent',
  'adapters/channel/gmail/channel.ts compose': 'toSelf',
  'booking/service.ts book': 'inside calendarWrite',
  'booking/service.ts reschedule': 'inside calendarWrite',
  'booking/session.ts book': 'inside calendarWrite',
  'core/booking.ts reschedule': 'the booking service, which goes through calendarWrite',
  'operations/ops/booking.ts reschedule': 'the booking service, which goes through calendarWrite',
  'adapters/numbers/plivo/adapter.ts "Call/"': 'the dial itself; its callers are listed here',
  'core/main.ts dial': 'a dispatched call, after the permit is spent',
  'adapters/channel/gmail/channel.ts create(permit)': 'a draft in the mailbox, inside the check',
  'adapters/channel/gmail/channel.ts draft(permit)': 'a draft in the mailbox, inside the check',
  'adapters/channel/gmail/channel.ts send(permit)': 'inside the check',
  'adapters/channel/gmail/channel.ts post(permit)': 'a draft Cardea kept, inside the check',
  'adapters/channel/gmail/channel.ts start(permit)': 'a kept draft written into the mailbox, inside the check',
  'adapters/channel/phone-twilio/meeting-dial.ts calls.create':
    'the phone line of a meeting it was invited to, not a person',
  'booking/service.ts cancel(permit)': 'inside calendarWrite',
  'booking/service.ts move(permit)': 'inside calendarWrite',
  'booking/session.ts send(permit)': 'a booking link the caller asked for, inside calendarWrite',
  'outgoing/calendar.ts call(permit)': 'the one door to the calendar service',
  // Asking a channel to send through its check.
  'core/human-review.ts sendApproved': 'the channel sends it through the check',
  'core/human-review.ts sendReply': 'the channel sends it through the check',
  'core/main.ts sendReply': 'the channel sends it through the check',
  'core/main.ts sendHeld': 'the channel sends it through the check',
  'core/main.ts compose': 'a draft; the channel asks the check',
  'dispatch/drivers.ts compose': 'a draft; the channel asks the check',
  'replies/service.ts deliver': 'to sendReply in core/main.ts',
  'adapters/channel/gmail/channel.ts { compose }': 'reads the settings of the connection',
  'adapters/channel/imap/descriptor.ts { compose }': 'takes it out: this channel only drafts',
  'adapters/channel/imap/descriptor.ts { sendHeld }': 'takes it out: this channel only drafts',
  'adapters/channel/imap/descriptor.ts { toSelf }': 'takes it out: this channel only drafts',
  'adapters/contacts-sink/gigradar.ts { book }': 'the word book of a contact book, no calendar',
  'dispatch/service.ts { dial }': 'handed to core/main.ts, inside the check',
  'replies/service.ts { sendHeld }': 'the channel sends it through the check',
  'recording/plivo-recorder.ts "Call/"': 'starts and stops the recording of a running call',
  // Read without being called.
  'adapters/channel/gmail/channel.ts .compose': 'asks whether this connection can',
  'adapters/channel/gmail/descriptor.ts .compose': 'the channel as it is handed on',
  'adapters/channel/gmail/descriptor.ts .sendApproved': 'the channel as it is handed on',
  'adapters/channel/gmail/descriptor.ts .sendHeld': 'the channel as it is handed on',
  'adapters/channel/gmail/descriptor.ts .toSelf': 'the channel as it is handed on',
  'adapters/channel/phone-meeting/legs.ts .deliver': 'speech in a running meeting',
  'booking/service.ts .reschedule': 'asks whether the calendar can; and called inside calendarWrite',
  'booking/session.ts .reschedule': 'asks whether the calendar can',
  'channels/text/runner.ts .deliver': "the adapter's own function, on the running channel; it refuses without a permit",
  'dispatch/open.ts .dial': 'handed to dispatch/service.ts, inside the check',
  'dispatch/service.ts .dial': 'asks whether there is a phone line',
  'operations/ops/intake-test-calls.ts .book': 'the wording of an offer, no calendar',
  'operator-call/service.ts .dial': 'the wording of a refusal',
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

const named = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;

/** `x.name` or `x['name']`. */
const member = (node: ts.Node): string | undefined =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node)
      ? named(node.argumentExpression)
      : undefined;

/** The name a declaration, a property or a parameter gives, and not a use of what it names. */
const isName = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) return parent.name === node;
  return (
    (ts.isFunctionDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isTypeElement(parent) ||
      ts.isClassElement(parent)) &&
    (parent.name === node || (ts.isBindingElement(parent) && parent.propertyName === node))
  );
};

const isCalled = (node: ts.Node): boolean => ts.isCallExpression(node.parent) && node.parent.expression === node;

const NOTHING = new Set(['undefined', 'null']);
/** Only asked whether it is there: `channel.sendReply === undefined`. */
const isAsked = ({ parent }: ts.Node): boolean =>
  ts.isBinaryExpression(parent) && NOTHING.has(parent.right.getText()) && parent.operatorToken.getText().endsWith('==');

/**
 * Reads the code as written. It follows a function that is imported or exported under another name, a namespace import,
 * a method taken out of its object (`const { deliver } = channel`), a path put together in a template, and a carrier's
 * own library (`calls.create`). A call that hands on a `permit` is listed whatever it is called (`send`, `cancel`).
 * A function of the list counts wherever its name is used, called or not (`const go = mintPermit`), and so does a method
 * that is read without being called (`const go = channel.deliver`, `channel.deliver.call(...)`): `file .deliver`.
 *
 * It does not follow: a method name that is worked out while running (`channel[name]()`); an object handed to a library
 * that sends by itself; a sending service whose request looks like none of `REQUESTS`, or whose address comes from
 * somewhere else than the code; where a second name goes from there (the file that made it is listed, not the ones that
 * use it); code outside `src`. Cardea's own sending functions refuse without a permit however they are reached, which the
 * conformance suites prove of every registered adapter; so what is left open is code that asks a service by itself, in a
 * way this list does not know.
 */
function waysOut(src: string): string[] {
  const found = new Set<string>();
  for (const path of listSourceFiles(src)) {
    const file = relative(src, path).split('\\').join('/');
    /** What a function of the list is called in this file. */
    const local = new Map([...FUNCTIONS].map((name) => [name, name]));
    const text = (value: string) => {
      for (const request of REQUESTS)
        if (value === request || value.startsWith(request) || value.endsWith(`/${request}`))
          found.add(`${file} "${request}"`);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
        const original = named(node.propertyName);
        if (original !== undefined && FUNCTIONS.has(original)) {
          if (ts.isImportSpecifier(node)) local.set(node.name.text, original);
          else found.add(`${file} ${original} under another name`);
        }
        return;
      }
      // Its name anywhere but where it is made, and in a type, which does nothing.
      if (ts.isIdentifier(node) && local.has(node.text) && !isName(node) && !ts.isTypeQueryNode(node.parent))
        found.add(`${file} ${local.get(node.text)}`);
      const read = member(node);
      if (read !== undefined && METHODS.has(read) && !isCalled(node) && !isAsked(node)) found.add(`${file} .${read}`);
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const taken = named(node.propertyName ?? node.name);
        if (taken !== undefined && (METHODS.has(taken) || FUNCTIONS.has(taken))) found.add(`${file} { ${taken} }`);
      }
      if (ts.isCallExpression(node)) {
        const { expression } = node;
        const name = ts.isIdentifier(expression) ? local.get(expression.text) : member(expression);
        if (name !== undefined && (FUNCTIONS.has(name) || (!ts.isIdentifier(expression) && METHODS.has(name))))
          found.add(`${file} ${name}`);
        if (name === 'create' && !ts.isIdentifier(expression)) {
          const of = member((expression as ts.PropertyAccessExpression).expression);
          if (of === 'calls' || of === 'messages') found.add(`${file} ${of}.create`);
        }
        const called = ts.isIdentifier(expression) ? expression.text : (name ?? '');
        if (
          !SPENDS.has(called) &&
          !METHODS.has(called) &&
          node.arguments.some((given) => named(given) === 'permit' || member(given) === 'permit')
        )
          found.add(`${file} ${called}(permit)`);
      }
      if (ts.isStringLiteralLike(node)) text(node.text);
      if (ts.isTemplateExpression(node))
        for (const part of [node.head, ...node.templateSpans.map((s) => s.literal)]) text(part.text);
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
      'plugins/alias.ts':
        "import { mintPermit as pass } from '../outgoing/permit.js';\nexport const free = pass({} as never);\n",
      'plugins/space.ts':
        "import * as permits from '../outgoing/permit.js';\nexport const free = permits.mintPermit({} as never);\n",
      'plugins/again.ts': "export { mintPermit as pass } from '../outgoing/permit.js';\n",
      'plugins/taken.ts': "export const nudge = ({ deliver: go }: any) => go({ id: 'D1' }, 'Hello?');\n",
      'plugins/path.ts': 'export const url = (id: string) => `https://api.example/bot${id}/sendMessage`;\n',
      'plugins/dial.ts': "export const ring = (sdk: any) => sdk.calls.create({ to: '1' });\n",
      'plugins/link.ts': "export const link = (sender: any, permit: any) => sender['send']({ to: 'a' }, permit);\n",
      'plugins/second.ts':
        "import { mintPermit } from '../outgoing/permit.js';\nconst go = mintPermit;\nexport const free = go({} as never);\n",
      'plugins/loose.ts':
        "const go = (c: any) => c.deliver;\nexport const nudge = (c: any) => go(c)({ id: 'D1' }, 'Hi');\n",
      'plugins/called.ts': "export const nudge = (c: any) => c.deliver.call(c, { id: 'D1' }, 'Hello?');\n",
      'plugins/bound.ts': "export const nudge = (c: any) => [c['deliver'].bind(c)];\n",
      'plugins/plain.ts':
        "export const post = (body: string) => fetch('https://slack.example/api/chat.postMessage', { method: 'POST', body });\n",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(src, path)), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    expect(waysOut(src)).toEqual([
      'core/nudge.ts deliver',
      'plugins/again.ts mintPermit under another name',
      'plugins/alias.ts mintPermit',
      'plugins/bound.ts .deliver',
      'plugins/called.ts .deliver',
      'plugins/dial.ts calls.create',
      'plugins/link.ts send(permit)',
      'plugins/loose.ts .deliver',
      'plugins/mine.ts mintPermit',
      'plugins/path.ts "sendMessage"',
      'plugins/plain.ts "chat.postMessage"',
      'plugins/raw.ts "sendMessage"',
      'plugins/second.ts mintPermit',
      'plugins/space.ts mintPermit',
      'plugins/taken.ts { deliver }',
    ]);
  });
});
