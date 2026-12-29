// The two phones of a `scripts/live-acceptance` run (PANT-2788), as Plivo webhooks the script serves under
// /la/ on the run's public address. The carrier runs them on real numbers of the same account:
//   caller    the script's outbound call to the install's number. It listens (<GetInput> speech), and
//             after each thing it hears says its next line; once its lines are said it keeps listening,
//             and when it hears the operator it says goodbye and hangs up.
//   operator  the operator number, which the install rings on a call of its own. It notes the caller ID that
//             call came with, listens to the whisper, and when it is told to press 1 presses it and speaks.
// Every webhook checks the carrier's V3 signature with the account's auth token, as the install does.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LoopbackServer } from '../support/pack-servers.js';
import { plivoSignature } from './fake-plivo-net.js';

export const OPERATOR_LINE = 'Operator here, go ahead.';
export const GOODBYE_LINE = 'Thank you, goodbye.';
/** How many times in a row the caller listens to silence before it gives up and hangs up. */
const QUIET_TRIES = 4;

/** What one call did, as the phones saw it. */
export interface CallRecord {
  /** Everything the caller heard, one entry per <GetInput> result. */
  callerHeard: string[];
  /** The lines the caller said. */
  callerSaid: string[];
  /** The number the operator's phone saw the call come from (Plivo's From, no plus). */
  operatorFrom?: string;
  /** What the operator's phone heard before pressing. */
  whisper: string[];
  /** The operator pressed 1. */
  pressed: boolean;
  /** The caller heard the operator after pressing. */
  connected: boolean;
  /** The call is over for the caller: it hung up (goodbye or silence) or was hung up on. */
  callerDone: boolean;
  /** Whether the operator's phone was set to press 1 on this call. */
  operatorAnswers: boolean;
}

export interface Phones extends LoopbackServer {
  port: number;
  /**
   * Starts a new call: the caller will say `lines`. With `operatorAnswers` false the operator's phone
   * listens to the whisper and never presses 1, as an operator who does not take the call. Returns the
   * call's record, filled in as the call goes.
   */
  next(lines: string[], opts?: { operatorAnswers?: boolean }): CallRecord;
  /** Webhooks refused (bad signature, unknown path). */
  refused: string[];
  /** The answer address of the caller script, for the outbound call. */
  callerAnswerUrl: string;
  /** Where the carrier reports the caller's call ended. */
  callerHangupUrl: string;
  /** The answer address of the operator phone, for the operator number's application. */
  operatorAnswerUrl: string;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** `port` 0 takes a free one. */
export async function phonesServer(publicUrl: string, authToken: () => string, port = 0): Promise<Phones> {
  const base = publicUrl.replace(/\/+$/, '');
  const refused: string[] = [];
  let lines: string[] = [];
  let quiet = 0;
  let record: CallRecord = blank(true);

  function blank(operatorAnswers: boolean): CallRecord {
    return {
      callerHeard: [],
      callerSaid: [],
      whisper: [],
      pressed: false,
      connected: false,
      callerDone: false,
      operatorAnswers,
    };
  }
  const listen = (who: 'caller' | 'operator', seconds: number) =>
    `<GetInput action="${base}/la/${who}/heard" method="POST" inputType="speech" executionTimeout="${seconds}" speechEndTimeout="1" language="en-US" redirect="true"></GetInput>` +
    `<Redirect method="POST">${base}/la/${who}/quiet</Redirect>`;
  const say = (text: string) => `<Speak>${escapeXml(text)}</Speak>`;

  function caller(step: string, params: URLSearchParams): string {
    if (step === 'hangup') {
      // The far end hung up (the install, after taking a message): the call is over for the caller too.
      record.callerDone = true;
      return '';
    }
    if (step === 'answer') return listen('caller', 20);
    if (step === 'quiet') {
      quiet += 1;
      if (quiet >= QUIET_TRIES) {
        record.callerDone = true;
        return '<Hangup/>';
      }
      return listen('caller', 30);
    }
    // heard
    quiet = 0;
    const speech = (params.get('Speech') ?? '').trim();
    if (speech) record.callerHeard.push(speech);
    if (/operator here/i.test(speech)) {
      record.connected = true;
      record.callerDone = true;
      record.callerSaid.push(GOODBYE_LINE);
      return `${say(GOODBYE_LINE)}<Wait length="1"></Wait><Hangup/>`;
    }
    const line = lines.shift();
    if (line === undefined) return listen('caller', 30);
    record.callerSaid.push(line);
    return say(line) + listen('caller', 20);
  }

  function operator(step: string, params: URLSearchParams): string {
    if (step === 'hangup') return '';
    if (step === 'answer') {
      record.operatorFrom = (params.get('From') ?? '').replace(/^\+/, '');
      return listen('operator', 20);
    }
    if (step === 'quiet') return '<Hangup/>';
    const speech = (params.get('Speech') ?? '').trim();
    if (speech) record.whisper.push(speech);
    if (!/press\s*(1|one)\b/i.test(record.whisper.join(' '))) return listen('operator', 15);
    // An operator who does not take the call presses nothing: the install's offer runs out.
    if (!record.operatorAnswers) return '<Wait length="60"></Wait><Hangup/>';
    record.pressed = true;
    return `<DTMF>1</DTMF><Wait length="3"></Wait>${say(OPERATOR_LINE)}<Wait length="30"></Wait><Hangup/>`;
  }

  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://phones').pathname;
      const match = /^\/la\/(caller|operator)\/(answer|heard|quiet|hangup)$/.exec(path);
      const body = await readBody(req);
      const params = new URLSearchParams(body);
      const nonce = String(req.headers['x-plivo-signature-v3-nonce'] ?? '');
      const sent = String(req.headers['x-plivo-signature-v3'] ?? '').split(',');
      const fields = Object.fromEntries(params);
      const expected = plivoSignature(`${base}${path}`, fields, authToken(), nonce);
      if (!match || req.method !== 'POST' || !nonce || !sent.includes(expected)) {
        refused.push(path);
        return res.writeHead(403).end();
      }
      const [, who, step] = match as unknown as [string, 'caller' | 'operator', string];
      const xml = who === 'caller' ? caller(step, params) : operator(step, params);
      res.writeHead(200, { 'content-type': 'application/xml' }).end(`<Response>${xml}</Response>`);
    })().catch(() => res.writeHead(500).end());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port }, resolve);
  });
  const bound = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${bound}`,
    port: bound,
    refused,
    callerAnswerUrl: `${base}/la/caller/answer`,
    callerHangupUrl: `${base}/la/caller/hangup`,
    operatorAnswerUrl: `${base}/la/operator/answer`,
    next(callerLines, opts = {}) {
      lines = [...callerLines];
      quiet = 0;
      record = blank(opts.operatorAnswers ?? true);
      return record;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
