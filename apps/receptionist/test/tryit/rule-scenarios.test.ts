// PANT-3530: every rule can be tried on the spot. `rules.try` plays a fixed caller script into a try-it session and
// returns what the receptionist said and how the call ended; the session is always hung up.
import { describe, expect, it } from 'vitest';
import type { TrySessions } from '../../src/core/stored-try.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { rulesTryOperation } from '../../src/operations/ops/your-rules.js';
import { RULE_SCENARIO_LINES, RULE_SCENARIOS } from '../../src/tryit/scenarios.js';

const SOUND = { fillers: false, chattiness: 'normal' as const };

function fakeSessions(endAfter: number): { sessions: TrySessions; heard: string[]; ended: string[] } {
  const heard: string[] = [];
  const ended: string[] = [];
  const sessions: TrySessions = {
    start: async () => ({ sessionId: 'try-1', openingLine: 'Hello, studio desk.', sound: SOUND }),
    say: async (_home, { text }) => {
      heard.push(text);
      return heard.length >= endAfter
        ? {
            kind: 'replies',
            replies: ['I will pass that on.'],
            ended: { kind: 'message_taken', messageId: 'm-1', why: 'caller_chose' },
            sound: SOUND,
          }
        : { kind: 'replies', replies: [`Reply ${heard.length}`], sound: SOUND };
    },
    end: async (_home, { sessionId }) => {
      ended.push(sessionId);
      return { pending: [] };
    },
    slugOf: () => 'studio',
    dispose: async () => {},
  };
  return { sessions, heard, ended };
}

const run = (sessions: TrySessions, scenario: string) =>
  rulesTryOperation.handler(
    createOperationContext({
      home: '/nowhere' as HomePath,
      via: 'cli',
      scopes: ['read', 'write'],
      services: { tryIt: sessions } as never,
    }),
    rulesTryOperation.input.parse({ slug: 'studio', scenario }),
  );

describe('trying a rule with a scripted caller', () => {
  it('offers the five callers the screen names, each with fixed lines', () => {
    expect([...RULE_SCENARIOS]).toEqual(['pushy_seller', 'real_client', 'urgent_client', 'recruiter', 'wrong_number']);
    for (const scenario of RULE_SCENARIOS) expect(RULE_SCENARIO_LINES[scenario].length).toBeGreaterThan(1);
  });

  it('plays the lines until the call ends and hangs up', async () => {
    const fake = fakeSessions(2);
    const result = await run(fake.sessions, 'pushy_seller');
    expect(fake.heard).toEqual(RULE_SCENARIO_LINES.pushy_seller.slice(0, 2));
    expect(result.turns.map((t) => t.caller)).toEqual(fake.heard);
    expect(result.outcome).toBe('message_taken');
    expect(result.opening_line).toBe('Hello, studio desk.');
    expect(fake.ended).toEqual(['try-1']);
  });

  it('reports no outcome when the call is still going after the last line', async () => {
    const fake = fakeSessions(99);
    const result = await run(fake.sessions, 'wrong_number');
    expect(fake.heard).toEqual([...RULE_SCENARIO_LINES.wrong_number]);
    expect(result.outcome).toBeNull();
    expect(fake.ended).toEqual(['try-1']);
  });

  it('refuses an unknown scenario', () => {
    expect(rulesTryOperation.input.safeParse({ slug: 'studio', scenario: 'salesman' }).success).toBe(false);
  });
});
