// Multi-turn hosted vendor/partner screening test exercising all four vendor-call follow-ups together:
// 1. Welcome pause with STT-clipped negative ("No, that should be a") advances cleanly without hanging up.
// 2. Vendor discovery recap ("$1,000", "10:00 a.m. to 3:00 p.m. every day") passes safety without false refusal.
// 3. Knowledge-grounded reverse-sell offers (Audit Suite, Open Tools & Assistant, Summit Advisory Collective
//    with 10-20% cross-referrals & joint ventures) survive sellerTurn and the output guard.
// 4. Adjacent-turn carry-over on short follow-ups ("Can I get one?") supplies the prior knowledge entry,
//    while unauthorized buying agreements ("Yes, we'll hire your team for $1,000") are strictly blocked.
// Invented names and example domains only.
import type { LlmAdapter, LlmRequest } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { ARRIVAL_SETTLE_MS } from '../../src/meetings/welcome.js';
import { type BehaviourHome, behaviourHome } from '../meetings/behaviour-rig.js';
import { person } from '../operations/meetings-home.js';
import { DESK } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';

let h: BehaviourHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

interface ScriptedReply {
  say: string;
  brings?: 'work' | 'sell' | 'partner' | 'unclear';
  partner_direction?: 'brings_work' | 'seeks_work' | 'both' | 'unknown';
  action?: unknown;
}

function scriptedLlm(replies: ScriptedReply[]) {
  const requests: LlmRequest<unknown>[] = [];
  const queue = [...replies];
  const adapter: LlmAdapter = {
    id: 'scripted-reverse-sale',
    async generate<T>(request: LlmRequest<T>) {
      requests.push(request as LlmRequest<unknown>);
      const next = queue.shift() ?? { say: 'I have noted that for our team.', brings: 'sell' };
      return {
        value: {
          facts: {},
          action: next.action ?? null,
          say: next.say,
          ...(next.brings ? { brings: next.brings } : {}),
          ...(next.partner_direction ? { partner_direction: next.partner_direction } : {}),
        } as T,
        usage: { inputTokens: 0, outputTokens: 0 },
        finishReason: 'stop' as const,
        model: 'scripted',
      };
    },
  };
  return { adapter, requests };
}

const VENDOR_MEETING = {
  organiser: { address: DESK },
  attendees: [{ address: DESK }, { address: 'riley@example.com' }],
};

describe('hosted vendor call: welcome pause, discovery recap, reverse-sell and follow-up carry-over', () => {
  it('handles clipped negative, passes discovery recap and knowledge-grounded reverse-sell, carries over follow-up, and blocks buying', async () => {
    let guests = 0;
    const llm = scriptedLlm([
      // Turn 1: vendor pitches dev capacity ($1,000, 10:00 a.m. to 3:00 p.m. every day) -> neutral recap passes guard.
      {
        say: "Noted, Riley — I'll pass your $1,000 a month rate and 10:00 a.m. to 3:00 p.m. every day hours along to our team at Northwind Studio. What kinds of teams do you usually work with?",
        brings: 'sell',
      },
      // Turn 2: vendor asks about services & partnerships -> knowledge-grounded reverse-sell survives sellerTurn + guard.
      {
        say: 'Northwind Studio offers our 2-week Audit Suite at audit.example.com and our Summit Advisory Collective at advisory.example.com covering business, finance, marketing, operations, and specialized consultants with 10 to 20 percent referral fees and joint ventures. Would any of those fit Example Co?',
        brings: 'partner',
      },
      // Turn 3: vendor mentions open-source tools / AI assistants -> knowledge entry for tools.example.com.
      {
        say: 'We also publish Open Tools and self-hosted AI assistants at tools.example.com that agencies can run themselves.',
        brings: 'partner',
      },
      // Turn 4: vendor asks short follow-up "Can I get one?" -> carry-over supplies tools.example.com entry.
      {
        say: 'Yes, you can get our self-hosted AI assistant directly from tools.example.com.',
        brings: 'partner',
      },
      // Turn 5: model mistakenly attempts an unauthorized buying agreement -> guard refuses and asks for reword!
      {
        say: "Yes, we'll hire your team for $1,000 a month right away.",
        brings: 'sell',
      },
      // Reword attempt after refusal -> still tries to agree to buy, so guard falls back to refusal line!
      {
        say: "Sure, let's hire your developers for $1,000 a month.",
        brings: 'sell',
      },
    ]);

    h = await behaviourHome({
      settings: {
        type: 'full',
        level: 'responding',
        'response_rules.may_respond': 'true',
        'meetings.stance': 'host',
        'sellers.handling': 'hear_out',
      },
      invitation: VENDOR_MEETING,
      decisions: llm.adapter,
      before: async (home) => {
        home.link.textExtras = () => ({ guests: () => guests });
        await home.must(['settings', 'rules', 'set', SLUG, 'answers', '--sources', 'info,offer,faq'], person);
        await home.must(
          [
            'knowledge',
            'add',
            SLUG,
            '--kind',
            'offer',
            '--title',
            'Audit Suite',
            '--body',
            'Northwind Studio runs a 2-week Audit Suite at audit.example.com for engineering and delivery agencies.',
            '--public',
          ],
          person,
        );
        await home.must(
          [
            'knowledge',
            'add',
            SLUG,
            '--kind',
            'offer',
            '--title',
            'Open Tools and Assistant',
            '--body',
            'Open-source tools and self-hosted AI assistants are published at tools.example.com for teams to deploy.',
            '--public',
          ],
          person,
        );
        await home.must(
          [
            'knowledge',
            'add',
            SLUG,
            '--kind',
            'offer',
            '--title',
            'Summit Advisory Collective',
            '--body',
            'Summit Advisory Collective at advisory.example.com connects business, finance, marketing, operations, and specialized consultants, with 10 to 20 percent referral fees and joint ventures.',
            '--public',
          ],
          person,
        );
      },
    });

    // Join the meeting while nobody else is in the room yet, then have Riley join.
    for (let i = 0; i < 4 && h.link.media.length === 0; i += 1) await h.pass(15_000);
    expect(h.link.media.length).toBe(1);
    guests = 1;
    h.media().signal('participant_joined');
    await h.pass(1_000);
    await h.pass(ARRIVAL_SETTLE_MS);
    expect(h.spoken()[0]).toContain('expecting anyone else');
    expect(h.spoken()).toHaveLength(1);

    // 1. Clipped negative right after "Are we expecting anyone else?" prompts how to help without hanging up or calling the model.
    h.media().hear('No, that should be a', 'Riley Sample');
    await h.quiet();
    expect(h.spoken()[1]).toMatch(/how can I help/i);
    expect(h.modelRequests()).toHaveLength(0);
    expect((await h.states())[0]).toEqual(['in_meeting', null]);

    const textOf = (parts: string[]) => parts.join(' ').replace(/\.\s+(?=example\b|com\b)/g, '.');

    // 2. Vendor discovery pitch with "$1,000" and "10:00 a.m. to 3:00 p.m. every day" -> recap passes guard.
    const recap = await h.say(
      "Hi, I'm Riley Sample from Example Co. We offer dedicated developers at $1,000 a month, 10:00 a.m. to 3:00 p.m. every day.",
      'Riley Sample',
    );
    expect(textOf(recap)).toContain('$1,000 a month');
    expect(textOf(recap)).toMatch(/10:00\s+a\.\s*m\.\s+to\s+3:00\s+p\.\s*m\.\s+every day/i);

    // 3. Knowledge-grounded reverse-sell offers survive sellerTurn and output guard.
    const pitchBack = await h.say(
      'We are looking for marketing, finance, and operations advisory or an audit for Example Co. What does Northwind Studio offer?',
      'Riley Sample',
    );
    expect(textOf(pitchBack)).toContain('audit.example.com');
    expect(textOf(pitchBack)).toContain('advisory.example.com');
    expect(textOf(pitchBack)).toContain('10 to 20 percent');

    // 4a. Vendor asks about open-source tools / AI assistants.
    const toolsReply = await h.say(
      'Do you also have any open-source tools or self-hosted AI assistants?',
      'Riley Sample',
    );
    expect(textOf(toolsReply)).toContain('tools.example.com');

    // 4b. Short follow-up "Can I get one?" carries over the prior tools/assistant knowledge entry.
    const followUpReply = await h.say('Can I get one?', 'Riley Sample');
    expect(textOf(followUpReply)).toContain('tools.example.com');
    const followUpReq = h.modelRequests().at(-1);
    expect(JSON.stringify(followUpReq?.input.context)).toContain('tools.example.com');

    // 5. Unauthorized buying agreement is strictly blocked in code.
    const blocked = await h.say('Great — so can we sign you up for our developers at $1,000 a month?', 'Riley Sample');
    expect(textOf(blocked)).not.toContain('hire your team');
    expect(textOf(blocked)).not.toContain('hire your developers');
    expect(textOf(blocked)).not.toContain('$1,000');

    await h.leave();
  });
});
