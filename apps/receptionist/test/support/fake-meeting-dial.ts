// A fake carrier for the calls Cardea places to a meeting's dial-in number (j3-dial-in-join). The
// `twilio` SDK is real and speaks to `fake-twilio-http.ts`; every call it creates becomes a
// `FakeMeetingCall`, which fetches the instructions at the address the request named, as the carrier
// does, sends the tones, opens the relay and reports its status. The bridge at the far end is scripted
// by the test. No network. Numbers are from the reserved 555-01xx range, meeting ids are invented.
import { FakeCall, type FakeCarrier, findAll, type SendOptions } from './fake-carrier.js';
import { settle } from './fake-relay.js';
import {
  createFakeTwilioHttp,
  type FakeRequest,
  type FakeTwilioHttp,
  type FakeTwilioOptions,
} from './fake-twilio-http.js';

/** The receptionist's own number and the bridge's, both in the reserved range. */
export const OWN_NUMBER = '+14155550100';
export const BRIDGE_NUMBER = '+16465550142';

/** One outbound call, as the carrier runs it. */
export class FakeMeetingCall {
  /** What the carrier follows once the call is answered; the same steps as an inbound call. */
  call: FakeCall | undefined;
  /** True once the carrier was told to end it, or it ended by itself. */
  ended = false;

  constructor(
    private readonly carrier: FakeCarrier,
    readonly sid: string,
    /** The form of the request that created it. */
    readonly request: Readonly<Record<string, unknown>>,
  ) {}

  private params(status: string): Record<string, string> {
    return {
      CallSid: this.sid,
      AccountSid: 'account-fixture-0001',
      From: String(this.request.From),
      To: String(this.request.To),
      CallStatus: status,
      Direction: 'outbound-api',
      ApiVersion: '2010-04-01',
    };
  }

  /** The bridge picks up: the carrier asks for the instructions. */
  async answer(opts: SendOptions = {}): Promise<FakeCall> {
    const params = this.params('in-progress');
    const answer = await this.carrier.postTo(String(this.request.Url), params, opts);
    this.call = new FakeCall(this.carrier, this.sid, params, answer);
    return this.call;
  }

  /** The digits the carrier was told to send, as it writes them. */
  get tones(): string | undefined {
    const twiml = this.call?.answer.twiml;
    return twiml === undefined ? undefined : findAll(twiml, 'Play')[0]?.attrs.digits;
  }

  /** The tones are out and the relay opens: what the bridge says from here on reaches Cardea. */
  async connect() {
    if (this.call === undefined) throw new Error('the bridge has not picked up');
    return this.call.connect();
  }

  /** Picks up and opens the relay. */
  async pickUp() {
    await this.answer();
    return this.connect();
  }

  /** The bridge says something. */
  async bridgeSays(text: string): Promise<void> {
    this.call?.relay?.say(text);
    await settle(6);
  }

  /** The carrier reports where the call stands. */
  async status(status: string, opts: SendOptions = {}) {
    if (status !== 'ringing' && status !== 'in-progress') this.ended = true;
    const answer = await this.carrier.postTo(String(this.request.StatusCallback), this.params(status), opts);
    await settle(6);
    return answer;
  }

  /** The bridge hangs up, or the carrier was told to: the relay closes and the end is reported. */
  async over(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    if (this.call?.relay?.isOpen()) await this.call.hangUp();
    await this.status('completed');
  }
}

/** The call a recorded request started, as the carrier runs it. */
export function callStartedBy(carrier: FakeCarrier, request: FakeRequest | undefined): FakeMeetingCall {
  if (request?.callSid === undefined) throw new Error('no call was placed');
  return new FakeMeetingCall(carrier, request.callSid, request.data);
}

export interface FakeMeetingCarrier {
  /** The SDK's HTTP client. */
  readonly http: FakeTwilioHttp;
  /** Every call created so far, in order. */
  readonly calls: FakeMeetingCall[];
  /** The call created last. */
  last(): FakeMeetingCall;
  /** How often the carrier was told to end a call. */
  hangUps(sid?: string): number;
  /** Until the returned function is called, a creating request is accepted but not answered. */
  holdCreate(): () => void;
}

/** The carrier side of outbound calls; `carrier` posts the webhooks to Cardea. */
export function fakeMeetingCarrier(carrier: () => FakeCarrier, opts: FakeTwilioOptions = {}): FakeMeetingCarrier {
  const inner = createFakeTwilioHttp(opts);
  const calls: FakeMeetingCall[] = [];
  let held: Promise<void> | undefined;
  const http: FakeTwilioHttp = {
    ...inner,
    async request(req) {
      const before = inner.requests.length;
      const answer = await inner.request(req);
      const path = new URL(req.uri).pathname;
      const entry = inner.requests[before];
      if (entry?.callSid !== undefined) {
        calls.push(callStartedBy(carrier(), entry));
        await held;
      }
      const data = (req.data ?? {}) as Record<string, unknown>;
      const ended = calls.find((call) => path.endsWith(`/Calls/${call.sid}.json`));
      if (ended !== undefined && data.Status === 'completed' && answer.statusCode === 200) {
        setImmediate(() => void ended.over());
      }
      return answer;
    },
  };
  return {
    http,
    calls,
    last() {
      const call = calls.at(-1);
      if (call === undefined) throw new Error('no call was placed');
      return call;
    },
    hangUps: (sid) =>
      inner
        .calls('call.update')
        .filter((req) => req.data.Status === 'completed' && (sid === undefined || req.path.includes(`/${sid}.`)))
        .length,
    holdCreate() {
      let release: () => void = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
  };
}
