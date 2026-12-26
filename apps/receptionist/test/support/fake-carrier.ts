// A fake phone carrier (s1-phone-twilio): signs webhooks with a test token the way the carrier does,
// follows the TwiML it is answered with (relay, dial, whisper, reconnect), opens the relay socket and
// plays a scripted caller. It builds on `FakeRelayClient`. By default it calls the channel's handlers
// in process; `test/support/fake-carrier-net.ts` gives it a transport over a loopback listener.
// No network beyond loopback. Numbers are from the fictional ranges only; the token is not a secret.
import twilio from 'twilio';
import type { PublicRequest, PublicSocket, RouteHandlers } from '../../src/contracts/index.js';
import { FAKE_CALLER, FAKE_NUMBER, FakeRelayClient, settle } from './fake-relay.js';

export const TEST_AUTH_TOKEN = 'fake-carrier-test-token';
export const OTHER_AUTH_TOKEN = 'fake-carrier-other-token';
export const TEST_PUBLIC_URL = 'https://cardea.example.com';
/** A well-formed route id for tests that mount nothing. */
export const TEST_ROUTE_ID = 'abcdefghijklmnopqrstuvwxya';

/** One element of a TwiML document. */
export interface TwimlNode {
  name: string;
  attrs: Record<string, string>;
  children: TwimlNode[];
  text: string;
}

const unescapeXml = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Parses the TwiML the SDK writes: elements, attributes and text; enough for a test to follow it. */
export function parseTwiml(xml: string): TwimlNode {
  const root: TwimlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: TwimlNode[] = [root];
  const token = /<\?[^>]*\?>|<\/([A-Za-z]+)>|<([A-Za-z]+)((?:\s+[A-Za-z]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (const match of xml.matchAll(token)) {
    const top = stack[stack.length - 1] as TwimlNode;
    if (match[1] !== undefined) {
      if (top.name !== match[1]) throw new Error(`TwiML closes ${match[1]} inside ${top.name}`);
      stack.pop();
    } else if (match[2] !== undefined) {
      const attrs: Record<string, string> = {};
      for (const attr of (match[3] ?? '').matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
        attrs[attr[1] as string] = unescapeXml(attr[2] as string);
      }
      const node: TwimlNode = { name: match[2], attrs, children: [], text: '' };
      top.children.push(node);
      if (match[4] !== '/') stack.push(node);
    } else if (match[5] !== undefined) {
      top.text += unescapeXml(match[5]);
    }
  }
  if (stack.length !== 1) throw new Error('TwiML is not well formed');
  const response = root.children[0];
  if (root.children.length !== 1 || response?.name !== 'Response') throw new Error('TwiML has no single Response');
  return response;
}

/** Every element named `name` under `node`, in document order. */
export function findAll(node: TwimlNode, name: string): TwimlNode[] {
  return node.children.flatMap((child) => [...(child.name === name ? [child] : []), ...findAll(child, name)]);
}

/** A carrier response as a test reads it. */
export interface CarrierAnswer {
  status: number;
  body: string;
  /** The parsed TwiML of a 200 answer; `undefined` otherwise. */
  twiml: TwimlNode | undefined;
}

/** How the fake carrier reaches Cardea. */
export interface CarrierTransport {
  calledNumber?: string;
  post(req: {
    pathSuffix: string;
    path: string;
    query: string;
    headers: Record<string, string>;
    body: string;
  }): Promise<{ status: number; body: string }>;
  /** Opens the relay socket with the given handshake headers; `relay.socket` is Cardea's end in process. */
  openRelay(req: {
    path: string;
    query: string;
    headers: Record<string, string>;
    relay: FakeRelayClient;
  }): Promise<void>;
}

/** The in-process transport: the handlers are called as the public mount would call them. */
export function inProcessTransport(handlers: RouteHandlers, routeId: string): CarrierTransport {
  const request = (
    method: 'GET' | 'POST',
    pathSuffix: string,
    path: string,
    query: string,
    headers: Record<string, string>,
  ): PublicRequest => ({ method, routeId, pathSuffix, path, query, headers });
  return {
    async post({ pathSuffix, path, query, headers, body }) {
      const handler = handlers.http?.[pathSuffix];
      if (handler === undefined) return { status: 404, body: '' };
      const answer = await handler({
        ...request('POST', pathSuffix, path, query, headers),
        rawBody: Buffer.from(body, 'utf8'),
      });
      const text = answer.body === undefined ? '' : typeof answer.body === 'string' ? answer.body : '';
      return { status: answer.status, body: text };
    },
    async openRelay({ path, query, headers, relay }) {
      const handler = handlers.ws?.relay;
      if (handler === undefined) throw new Error('the channel has no relay handler');
      handler(relay.socket as PublicSocket, request('GET', 'relay', path, query, headers));
      await settle();
    },
  };
}

export interface FakeCarrierOptions {
  /** The channel's handlers, for the in-process transport. */
  handlers?: RouteHandlers;
  transport?: CarrierTransport;
  /** The token webhooks are signed with. */
  token?: string;
  /** The public address the carrier believes it is calling. */
  publicUrl?: string;
  routeId?: string;
}

export interface SendOptions {
  /** `null` sends no signature header; a string sends exactly that. Default: a valid signature. */
  signature?: string | null;
  /** Sign with this token instead of the carrier's. */
  token?: string;
  query?: string;
}

let nextCall = 1;

export class FakeCarrier {
  readonly token: string;
  readonly publicUrl: string;
  readonly routeId: string;
  /** Every TwiML document Cardea answered with, in order. */
  readonly answers: CarrierAnswer[] = [];
  private readonly transport: CarrierTransport;

  constructor(opts: FakeCarrierOptions) {
    this.token = opts.token ?? TEST_AUTH_TOKEN;
    this.publicUrl = opts.publicUrl ?? TEST_PUBLIC_URL;
    this.routeId = opts.routeId ?? TEST_ROUTE_ID;
    if (opts.transport) this.transport = opts.transport;
    else if (opts.handlers) this.transport = inProcessTransport(opts.handlers, this.routeId);
    else throw new Error('a fake carrier needs the handlers or a transport');
  }

  /** The signature the carrier would send for this URL and form. */
  sign(url: string, params: Record<string, string>, token = this.token): string {
    return twilio.getExpectedTwilioSignature(token, url, params);
  }

  hookUrl(suffix: string): string {
    return `${this.publicUrl}/hooks/${this.routeId}/${suffix}`;
  }

  /** Posts a signed form to a full webhook URL, as given in TwiML or set on the number. */
  async postTo(url: string, params: Record<string, string>, opts: SendOptions = {}): Promise<CarrierAnswer> {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const query = opts.query ?? parsed.search.replace(/^\?/, '');
    const signed = `${parsed.origin}${path}${query === '' ? '' : `?${query}`}`;
    const signature = opts.signature === undefined ? this.sign(signed, params, opts.token) : opts.signature;
    const answer = await this.transport.post({
      pathSuffix: path.split('/').pop() ?? '',
      path,
      query,
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        ...(signature === null ? {} : { 'x-twilio-signature': signature }),
      },
      body: new URLSearchParams(params).toString(),
    });
    const carrierAnswer: CarrierAnswer = {
      ...answer,
      twiml: answer.status === 200 && answer.body !== '' ? parseTwiml(answer.body) : undefined,
    };
    this.answers.push(carrierAnswer);
    return carrierAnswer;
  }

  post(suffix: string, params: Record<string, string>, opts: SendOptions = {}): Promise<CarrierAnswer> {
    return this.postTo(this.hookUrl(suffix), params, opts);
  }

  /** Opens a relay socket to a `wss://` URL from TwiML; the handshake is signed unless told otherwise. */
  async openRelay(url: string, opts: SendOptions = {}): Promise<FakeRelayClient> {
    const parsed = new URL(url);
    const query = parsed.search.replace(/^\?/, '');
    const signature = opts.signature === undefined ? this.sign(url, {}, opts.token) : opts.signature;
    const relay = new FakeRelayClient();
    await this.transport.openRelay({
      path: parsed.pathname,
      query,
      headers: signature === null ? {} : { 'x-twilio-signature': signature },
      relay,
    });
    return relay;
  }

  /** A caller dials the number: the voice webhook is posted and its answer kept on the call. */
  async call(
    opts: { from?: string; to?: string; stirVerstat?: string; extra?: Record<string, string>; send?: SendOptions } = {},
  ): Promise<FakeCall> {
    const callSid = opts.extra?.CallSid ?? `call-fixture-${String(nextCall++).padStart(4, '0')}`;
    const params: Record<string, string> = {
      CallSid: callSid,
      AccountSid: 'account-fixture-0001',
      From: opts.from ?? FAKE_CALLER,
      To: opts.to ?? this.transport.calledNumber ?? FAKE_NUMBER,
      CallStatus: 'ringing',
      Direction: 'inbound',
      ApiVersion: '2010-04-01',
      ...(opts.stirVerstat === undefined ? {} : { StirVerstat: opts.stirVerstat }),
      ...opts.extra,
    };
    const answer = await this.post('voice', params, opts.send);
    return new FakeCall(this, callSid, params, answer);
  }
}

/** What the operator does when their phone rings. */
export type OperatorMove =
  | { kind: 'accept' }
  /** Hears the whisper and presses another key, or none. */
  | { kind: 'decline'; digit?: string }
  /** The dial never reaches a person: the carrier reports this status and no whisper runs. */
  | { kind: 'unreached'; status: 'no-answer' | 'busy' | 'failed' | 'canceled' };

/** One call as the carrier drives it. */
export class FakeCall {
  /** The relay socket of the current relay session, once connected. */
  relay: FakeRelayClient | undefined;
  /** Every relay socket of this call, in order (the second is the message-only one). */
  readonly relays: FakeRelayClient[] = [];
  /** The last TwiML answer the carrier is acting on. */
  answer: CarrierAnswer;

  constructor(
    private readonly carrier: FakeCarrier,
    readonly callSid: string,
    private readonly callParams: Record<string, string>,
    answer: CarrierAnswer,
  ) {
    this.answer = answer;
  }

  private base(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.callParams, CallStatus: 'in-progress', ...extra };
  }

  private only(name: string): TwimlNode | undefined {
    return this.answer.twiml ? findAll(this.answer.twiml, name)[0] : undefined;
  }

  /** True when the carrier was told to refuse the call with a busy signal. */
  get busy(): boolean {
    return this.only('Reject')?.attrs.reason === 'busy';
  }

  /** The `<ConversationRelay>` of the current answer. */
  get relayNode(): TwimlNode | undefined {
    return this.only('ConversationRelay');
  }

  /** The custom parameters of the current relay instruction. */
  get relayParameters(): Record<string, string> {
    const node = this.relayNode;
    return Object.fromEntries((node ? findAll(node, 'Parameter') : []).map((p) => [p.attrs.name, p.attrs.value]));
  }

  /** Follows `<Connect><ConversationRelay>`: opens the socket and sends `setup`. */
  async connect(opts: SendOptions = {}): Promise<FakeRelayClient> {
    const node = this.relayNode;
    if (node?.attrs.url === undefined) throw new Error('the current answer has no relay to connect to');
    const relay = await this.carrier.openRelay(node.attrs.url, opts);
    this.relay = relay;
    this.relays.push(relay);
    relay.raw(
      JSON.stringify({
        type: 'setup',
        sessionId: `session-${this.callSid}-${this.relays.length}`,
        accountSid: 'account-fixture-0001',
        callSid: this.callSid,
        from: this.callParams.From,
        to: this.callParams.To,
        direction: 'inbound',
        customParameters: this.relayParameters,
      }),
    );
    await settle(6);
    return relay;
  }

  /** The caller says each line in turn, waiting for the reply to each. */
  async say(...lines: string[]): Promise<void> {
    const relay = this.relay;
    if (!relay) throw new Error('the call has no relay session');
    for (const line of lines) {
      if (!relay.isOpen()) return;
      const before = relay.sent.length;
      relay.say(line);
      for (let i = 0; i < 200 && relay.sent.length === before && relay.isOpen(); i++) await settle(1);
      await settle(4);
    }
  }

  /**
   * The relay session ended: posts the `<Connect>` action with the handoff data the session sent,
   * and makes Cardea's answer the current one. `tamper` changes or adds posted fields.
   */
  async sessionEnded(tamper: Record<string, string> = {}): Promise<CarrierAnswer> {
    const relay = this.relay;
    const connect = this.only('Connect');
    if (!relay || connect?.attrs.action === undefined) throw new Error('the call has no relay session to end');
    const end = relay.sent.find((m) => m.type === 'end') as { handoffData?: string } | undefined;
    const params = this.base({
      SessionId: `session-${this.callSid}-${this.relays.length}`,
      SessionStatus: end ? 'ended' : 'completed',
      SessionDuration: '12',
      ...(end?.handoffData === undefined ? {} : { HandoffData: end.handoffData }),
      ...tamper,
    });
    this.relay = undefined;
    this.answer = await this.carrier.postTo(connect.attrs.action, params);
    await settle(4);
    return this.answer;
  }

  /** The `<Dial>` of the current answer and its `<Number>`. */
  get dial(): { node: TwimlNode; number: TwimlNode } | undefined {
    const node = this.only('Dial');
    const number = node ? findAll(node, 'Number')[0] : undefined;
    return node && number ? { node, number } : undefined;
  }

  /**
   * Follows `<Dial>`: rings the operator, runs the whisper on the operator's leg when there is one,
   * and reports back. An accepted call stays bridged until `bridgedCallEnds`; anything else posts
   * the dial result at once and makes Cardea's answer the current one.
   */
  async operator(move: OperatorMove): Promise<{ whisper?: CarrierAnswer; pressed?: CarrierAnswer; bridged: boolean }> {
    const dial = this.dial;
    if (!dial) throw new Error('the current answer has no dial to follow');
    const leg = {
      CallSid: `${this.callSid}-operator`,
      ParentCallSid: this.callSid,
      AccountSid: 'account-fixture-0001',
      From: dial.node.attrs.callerId ?? (this.callParams.From as string),
      To: dial.number.text,
      Direction: 'outbound-dial',
      CallStatus: 'in-progress',
    };
    const whisperUrl = dial.number.attrs.url;
    if (move.kind === 'unreached') {
      await this.dialResult(move.status);
      return { bridged: false };
    }
    if (whisperUrl === undefined) {
      // A plain dial: answering is all it takes.
      if (move.kind === 'accept') return { bridged: true };
      await this.dialResult('no-answer');
      return { bridged: false };
    }
    const whisper = await this.carrier.postTo(whisperUrl, leg);
    const gather = whisper.twiml ? findAll(whisper.twiml, 'Gather')[0] : undefined;
    const digit = move.kind === 'accept' ? '1' : move.digit;
    if (gather?.attrs.action === undefined || digit === undefined) {
      // No key: the whisper falls through to its hang-up and the bridge never happens.
      await this.dialResult('completed');
      return { whisper, bridged: false };
    }
    const pressed = await this.carrier.postTo(gather.attrs.action, { ...leg, Digits: digit });
    const bridged = pressed.twiml !== undefined && pressed.twiml.children.length === 0;
    // The carrier's status for a leg the whisper hung up is not documented; `completed` is the hardest case.
    if (!bridged) await this.dialResult('completed');
    return { whisper, pressed, bridged };
  }

  /** Posts the `<Dial>` action with a dial status and makes Cardea's answer the current one. */
  async dialResult(status: string, extra: Record<string, string> = {}): Promise<CarrierAnswer> {
    const dial = this.dial;
    if (dial?.node.attrs.action === undefined) throw new Error('the current answer has no dial result to post');
    this.answer = await this.carrier.postTo(
      dial.node.attrs.action,
      this.base({ DialCallStatus: status, DialCallSid: `${this.callSid}-operator`, ...extra }),
    );
    await settle(4);
    return this.answer;
  }

  /** A bridged call is over: the operator or the caller hung up. */
  bridgedCallEnds(): Promise<CarrierAnswer> {
    return this.dialResult('completed', { DialBridged: 'true', DialCallDuration: '42' });
  }

  /** The caller hangs up during a relay session: the socket closes and the action is posted. */
  async hangUp(): Promise<void> {
    const relay = this.relay;
    const connect = this.only('Connect');
    relay?.hangUp();
    await settle(6);
    this.relay = undefined;
    if (connect?.attrs.action !== undefined) {
      this.answer = await this.carrier.postTo(
        connect.attrs.action,
        this.base({ CallStatus: 'completed', SessionStatus: 'completed' }),
      );
    }
    await settle(4);
  }
}

/** Waits, letting queued work run, until `check` holds. */
export async function eventually(check: () => boolean, rounds = 400): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    if (check()) return;
    await settle(1);
  }
  throw new Error('the condition did not become true');
}
