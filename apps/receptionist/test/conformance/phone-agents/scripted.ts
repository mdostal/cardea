// A scripted second `phone_agent` adapter for the conformance suite: an in-memory provider with its own ids, body
// shapes and signature (a header with a nonce-free `t.<hex>` HMAC over timestamp and body, unlike Retell's). It
// shows the core in src/phone-agent/ runs unchanged against a provider that is nothing like Retell.
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PHONE_AGENT_QUESTIONS,
  type PhoneAgentCall,
  type PhoneAgentEvent,
  type PhoneAgentInstance,
  type PhoneAgentQuestion,
  type PhoneAgentSpec,
} from '../../../src/contracts/phone-agent.js';
import type { PhoneAgentSubject, ProviderRequest, Signing } from '../phone-agent.suite.js';

const SECRET = 'scripted-signing-secret';
const HEADER = 'x-scripted-sig';
const NUMBER = '+15555550177';

const mac = (key: string, atMs: number, body: string) =>
  createHmac('sha256', key).update(`${atMs}.${body}`).digest('hex');

function signed(body: string, signing: Signing, atMs: number): ProviderRequest {
  const headers: Record<string, string> = {};
  if (signing === 'signed') headers[HEADER] = `${atMs}.${mac(SECRET, atMs, body)}`;
  if (signing === 'wrong') headers[HEADER] = `${atMs}.${mac('another', atMs, body)}`;
  if (signing === 'old') headers[HEADER] = `${atMs - 3_600_000}.${mac(SECRET, atMs - 3_600_000, body)}`;
  return { headers, rawBody: Buffer.from(body) };
}

export const subject: PhoneAgentSubject = {
  id: 'phone_agent.scripted',
  async create() {
    const agents = new Map<string, PhoneAgentSpec>();
    const numbers = new Map<string, string | undefined>([[NUMBER, undefined]]);
    const held = new Map<string, PhoneAgentCall>();
    const sent: string[] = [];
    let fetches = 0;
    let down = false;
    let next = 0;
    const reach = () => {
      if (down) throw new Error('the scripted provider cannot be reached');
    };
    const instance: PhoneAgentInstance = {
      options: { number: NUMBER, maxCallSeconds: 300, retentionDays: 7 },
      price: { centsPerMinute: 1, source: 'scripted' },
      setup: () => 'A scripted provider for tests.',
      async check() {
        return down ? { ok: false, reason: 'down' } : { ok: true };
      },
      async voices() {
        reach();
        return [{ id: 'v1', name: 'Scripted voice' }];
      },
      async numbers() {
        reach();
        return [...numbers].map(([number, agentId]) => ({ number, ...(agentId === undefined ? {} : { agentId }) }));
      },
      async publish(spec, existing) {
        reach();
        sent.push(JSON.stringify(spec));
        next += 1;
        const agentId = existing?.agentId ?? `s-${next}`;
        agents.set(agentId, spec);
        return { agentId, parts: {} };
      },
      async attach(agent, number) {
        reach();
        if (!numbers.has(number)) throw new Error('no such number');
        numbers.set(number, agent.agentId);
      },
      async detach(number) {
        reach();
        numbers.set(number, undefined);
      },
      async remove(agent, number) {
        const left: string[] = [];
        let detached = number === undefined;
        if (number !== undefined) {
          if (down) left.push(`the number ${number} still answers`);
          else {
            numbers.set(number, undefined);
            detached = true;
          }
        }
        const deleted = !down && (agents.delete(agent.agentId) || true);
        if (!deleted) left.push(`the agent ${agent.agentId}`);
        return { detached, deleted, left };
      },
      async verify(request) {
        const header = request.headers[HEADER];
        if (typeof header !== 'string') return false;
        const [ts, given] = header.split('.');
        const at = Number(ts);
        if (!Number.isSafeInteger(at) || Math.abs(request.nowMs - at) > 120_000 || given === undefined) return false;
        const want = Buffer.from(mac(SECRET, at, request.rawBody.toString('utf8')), 'hex');
        const got = Buffer.from(given, 'hex');
        return got.length === want.length && timingSafeEqual(got, want);
      },
      read(request): PhoneAgentEvent | undefined {
        try {
          const body = JSON.parse(request.rawBody.toString('utf8')) as Record<string, unknown>;
          if (body.kind === 'fn' && (PHONE_AGENT_QUESTIONS as readonly unknown[]).includes(body.fn)) {
            return {
              kind: 'question',
              callId: String(body.session),
              agentId: String(body.bot),
              question: body.fn as PhoneAgentQuestion,
              args: (body.input ?? {}) as Record<string, unknown>,
              ...(typeof body.caller === 'string' ? { from: body.caller } : {}),
            };
          }
          if (body.kind === 'over') return { kind: 'ended', call: body.record as PhoneAgentCall };
        } catch {
          return undefined;
        }
        return undefined;
      },
      answer(text) {
        return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ say: text }) };
      },
      async fetchCall(callId) {
        fetches += 1;
        reach();
        return held.get(callId);
      },
    };
    return {
      adapterId: 'phone_agent.scripted',
      instance,
      number: NUMBER,
      question: (q, signing, atMs) =>
        signed(
          JSON.stringify({
            kind: 'fn',
            fn: q.question,
            session: q.callId,
            bot: q.agentId,
            input: q.args,
            caller: q.from,
          }),
          signing,
          atMs,
        ),
      ended: (call, signing, atMs) => signed(JSON.stringify({ kind: 'over', record: call }), signing, atMs),
      holdCall: (call) => {
        held.set(call.callId, call);
      },
      agentCount: () => agents.size,
      answering: (number) => numbers.get(number),
      sent: () => sent.join('\n'),
      callFetches: () => fetches,
      setDown: (value) => {
        down = value;
      },
      dispose: async () => {},
    };
  },
};
