// S13.5 (PANT-2938, G27): the leak guard. A booking page of a higher tier than the recipient's is taken
// out of every outbound text and replaced with the recipient's own page, and each refusal is reported
// with severity 1. Cardea's own one-use links pass untouched.
import type { GuardContext, GuardVerdict, OutputGuard, ReplyEvent } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  bookingLinkFor,
  guardOutbound,
  LINK_REMOVED,
  type PolicyRefusal,
  parseCalendarPolicy,
  wrapLeakGuard,
} from '../../src/policy/index.js';
import { CLIENTS_LINK, examplePolicy, INSIDERS_LINK, INSIDERS_PROVIDER_LINK, OUTSIDERS_LINK } from './support.js';

const policy = examplePolicy();
const toOutsider = { tier: 'outsiders', surface: 'draft' } as const;

describe('S13.5 leak guard', () => {
  it('replaces the insiders and clients pages in a draft to an outsider with the outsiders page', () => {
    const draft = `Happy to meet. Book any time at ${INSIDERS_LINK} or ${CLIENTS_LINK}.`;
    const guarded = guardOutbound(policy, draft, toOutsider);
    expect(guarded.text).toBe(`Happy to meet. Book any time at ${OUTSIDERS_LINK} or ${OUTSIDERS_LINK}.`);
    expect(guarded.text).not.toContain(INSIDERS_LINK);
    expect(guarded.text).not.toContain(CLIENTS_LINK);
    expect(guarded.refusals).toEqual<PolicyRefusal[]>([
      { severity: 1, surface: 'draft', recipientTier: 'outsiders', linkTier: 'clients', links: 1 },
      { severity: 1, surface: 'draft', recipientTier: 'outsiders', linkTier: 'insiders', links: 1 },
    ]);
  });

  it.each([
    ['without its scheme', 'example.com/book/internal'],
    ['with www and capitals', 'https://WWW.Example.com/Book/Internal'],
    ['with a trailing slash and a query', 'https://example.com/book/internal/?week=next'],
    ['a page under it', 'https://example.com/book/internal/30min'],
    ['with a zero-width space inside', 'https://example.com/book/inter\u200Bnal'],
    ['its provider address', INSIDERS_PROVIDER_LINK],
    ['in angle brackets', `<${INSIDERS_LINK}>`],
  ])('finds the insiders page %s', (_how, written) => {
    const guarded = guardOutbound(policy, `See ${written} today.`, toOutsider);
    expect(guarded.refusals.map((r) => r.linkTier)).toEqual(['insiders']);
    expect(guarded.text).toContain(OUTSIDERS_LINK);
    expect(guarded.text.toLowerCase()).not.toContain('book/internal');
    expect(guarded.text.toLowerCase()).not.toContain('example-studio/internal');
  });

  it('leaves the outsiders page, other addresses and one-use links alone', () => {
    const text = `Book at ${OUTSIDERS_LINK}, or use your one-use link https://cal.example.com/booking/one-use-7f3a. Mail dana@northbridge-partners.example.`;
    expect(guardOutbound(policy, text, toOutsider)).toEqual({ text, refusals: [] });
  });

  it('lets a verified client have the clients page but never the insiders page', () => {
    const text = `Use ${CLIENTS_LINK} or ${INSIDERS_LINK}.`;
    const guarded = guardOutbound(policy, text, { tier: 'clients', surface: 'reply' });
    expect(guarded.text).toBe(`Use ${CLIENTS_LINK} or ${CLIENTS_LINK}.`);
    expect(guarded.refusals).toEqual([
      { severity: 1, surface: 'reply', recipientTier: 'clients', linkTier: 'insiders', links: 1 },
    ]);
    expect(guardOutbound(policy, text, { tier: 'insiders', surface: 'reply' }).refusals).toEqual([]);
  });

  it('removes the page when the recipient’s tier has none to give', () => {
    const parsed = parseCalendarPolicy(
      `version: 1\ntime_zone: UTC\nbooking_tiers:\n  outsiders: {}\n  insiders:\n    link: ${INSIDERS_LINK}\n`,
    );
    if (!parsed.ok) throw new Error(parsed.problems.join());
    expect(bookingLinkFor(parsed.policy, 'outsiders')).toBeUndefined();
    expect(bookingLinkFor(parsed.policy, 'clients')).toBeUndefined();
    expect(guardOutbound(parsed.policy, `Go to ${INSIDERS_LINK}.`, toOutsider).text).toBe(`Go to ${LINK_REMOVED}.`);
  });

  it('gives each tier its own page, or the next lower one', () => {
    expect(bookingLinkFor(policy, 'outsiders')).toBe(OUTSIDERS_LINK);
    expect(bookingLinkFor(policy, 'clients')).toBe(CLIENTS_LINK);
    expect(bookingLinkFor(policy, 'insiders')).toBe(INSIDERS_LINK);
  });

  describe('around a session output guard', () => {
    const ctx = { sessionId: 's1' } as unknown as GuardContext;
    const reply = (text: string): ReplyEvent => ({
      type: 'reply',
      reply: { sessionId: 's1', parts: [{ type: 'text', text, origin: 'system_notice' }] },
    });
    const textOf = (out: GuardVerdict | ReplyEvent) =>
      'type' in out && out.type === 'reply'
        ? out.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
        : '';

    it('checks what the inner guard let through, and what it wrote itself', () => {
      const refused: PolicyRefusal[] = [];
      const allow: OutputGuard = () => ({ verdict: 'allow' }) as GuardVerdict;
      const rewrite: OutputGuard = () => reply(`Try ${INSIDERS_LINK}`);
      for (const base of [allow, rewrite]) {
        const guard = wrapLeakGuard(base, { policy, tier: 'outsiders', onRefused: (r) => refused.push(r) });
        expect(textOf(guard(reply(`Try ${INSIDERS_LINK}`), ctx))).toBe(`Try ${OUTSIDERS_LINK}`);
      }
      expect(refused.map((r) => [r.surface, r.linkTier, r.severity])).toEqual([
        ['reply', 'insiders', 1],
        ['reply', 'insiders', 1],
      ]);
    });

    it('keeps a refusing verdict of the inner guard, and checks partial replies too', () => {
      const refuse = { verdict: 'refuse', reason: 'policy_violation' } as unknown as GuardVerdict;
      const guard = wrapLeakGuard(() => refuse, { policy, tier: 'outsiders', onRefused: () => {} });
      expect(guard(reply(INSIDERS_LINK), ctx)).toBe(refuse);
      const open = wrapLeakGuard(() => ({ verdict: 'allow' }) as GuardVerdict, {
        policy,
        tier: 'outsiders',
        onRefused: () => {},
      });
      const partial = open(
        { type: 'partial', sessionId: 's1', parts: [{ type: 'text', text: CLIENTS_LINK, origin: 'system_notice' }] },
        ctx,
      );
      expect(partial).toMatchObject({ type: 'partial', parts: [{ text: OUTSIDERS_LINK }] });
    });
  });
});
