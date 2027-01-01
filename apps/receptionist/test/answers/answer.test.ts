// M5.39: with answering on, the entry a caller asks about reaches the model as data, and the reply that
// uses it passes the guard.
import { describe, expect, it } from 'vitest';
import { ANSWERS_MAX_CHARS, isShortFollowUp } from '../../src/answers/provider.js';
import { ANSWERING_RULES_VERSION } from '../../src/screening/index.js';
import { answering, HOURS_QUESTION, HOURS_TEXT, say } from './support.js';

const REPLY = 'We are open on weekdays from nine to five. May I have your name?';

describe('M5.39 answering', () => {
  it('answers from public knowledge', async () => {
    const a = await answering();
    const run = await a.ask(
      [HOURS_QUESTION, 'Sam Example, thank you.'],
      [say(REPLY), say('Which company are you with?')],
    );
    expect(run.memory[0]).toEqual([HOURS_TEXT]);
    expect(run.model.requests[0]?.input.rules.text).toContain(ANSWERING_RULES_VERSION);
    expect(run.replies[0]).toBe(REPLY);
    expect(run.verdicts).toEqual([]);
    // Looked up for each turn from what was said in it: the next one asks nothing.
    expect(run.memory[1]).toEqual([]);
  });

  it('gives at most the entries and the text the rules allow, only from the kinds they name', async () => {
    const a = await answering();
    await a.add(
      ...[1, 2, 3, 4].map((n) => ({
        id: `offer-audit-${n}`,
        kind: 'offer',
        title: `Studio audit ${n}`,
        body: `An audit. ${'More about the audit. '.repeat(40)}`.trim(),
        visibility: 'public' as const,
      })),
    );
    const turn = (text: string) => ({ parts: [{ type: 'text' as const, text, origin: 'party' as const }] }) as never;
    const texts = async () =>
      (await a.provider.context(turn('Do you do a studio audit?'))).map((part) =>
        part.type === 'text' ? part.text : '',
      );

    await a.set({ answers: { max_entries_per_turn: 1 } });
    expect(await texts()).toHaveLength(1);
    await a.set({ answers: { max_entries_per_turn: 5 } });
    const most = await texts();
    expect(most.length).toBeGreaterThan(1);
    expect(most.join('').length).toBeLessThanOrEqual(ANSWERS_MAX_CHARS);
    await a.set({ answers: { sources: ['faq'] } });
    expect((await texts()).every((text) => text === HOURS_TEXT)).toBe(true);

    // Words that name no subject look nothing up, and neither does what is past the first 300 characters.
    await a.set({});
    expect(await a.provider.context(turn('Hello, how are you? Okay, thank you.'))).toEqual([]);
    expect(await a.provider.context(turn(`${'well '.repeat(70)} opening hours`))).toEqual([]);
  });

  it('answers "what do you do?" with the entries that say most about the company, public ones only', async () => {
    const a = await answering();
    await a.add(
      { id: 'company', kind: 'info', title: 'About the studio', body: 'We record music.', visibility: 'public' },
      { id: 'offer', kind: 'offer', title: 'Recording day', body: 'One day in the studio.', visibility: 'public' },
      { id: 'secret', kind: 'info', title: 'About the owner', body: 'PRIVATE-PLANS', visibility: 'private' },
    );
    const turn = (text: string) => ({ parts: [{ type: 'text' as const, text, origin: 'party' as const }] }) as never;
    const texts = async (text: string) =>
      (await a.provider.context(turn(text))).map((part) => (part.type === 'text' ? part.text : ''));
    for (const question of [
      'What do you do?',
      'Hi, how are you? So what do you guys actually do?',
      'Can you tell me about you?',
      'Who are you?',
    ]) {
      const found = await texts(question);
      expect(found[0], question).toContain('About the studio');
      expect(found[1], question).toContain('Recording day');
      expect(found.join(' '), question).not.toContain('PRIVATE-PLANS');
    }
    expect(await texts('Okay, thank you for this.')).toEqual([]);
    await a.set({ may_respond: false });
    expect(await texts('What do you do?')).toEqual([]);
  });

  it('recognises short elliptical follow-ups and ignores plain acknowledgements or closings', () => {
    for (const followUp of [
      'Can I get one?',
      'How does that work?',
      'Tell me more about it',
      'Could we use that too?',
      'What else do you offer?',
      "What's included?",
      "How's that work?",
      "I'd like one.",
      "I'd like to try it.",
      "I'll try one.",
      "What's the cost?",
    ]) {
      expect(isShortFollowUp(followUp), followUp).toBe(true);
    }
    for (const closing of [
      'Mm, thanks.',
      'Sam Example, thank you.',
      'Okay, got it.',
      'Sounds good.',
      'Thanks, talk soon.',
      'Bye!',
      'I like it, thanks.',
      'No, I do not want that.',
      "I wouldn't use it.",
      "I won't get one.",
      "I wouldn't try that.",
      "We don't use that.",
      "I can't use it.",
    ]) {
      expect(isShortFollowUp(closing), closing).toBe(false);
    }
  });

  it('carries over the prior public knowledge query on a short follow-up, not on closings', async () => {
    const a = await answering();
    const tools = {
      id: 'offer-open-tools',
      kind: 'offer',
      title: 'Open Tools and Assistant',
      body: 'Our open-source tools and self-hosted AI assistants are available at tools.example.com.',
      visibility: 'public' as const,
    };
    const toolsText = `knowledge entry: ${tools.title}\n${tools.body}`;
    await a.add(tools);

    const run = await a.ask(
      [
        'Do you offer any developer tools or self-hosted AI assistants?',
        'Can I get one?',
        'Okay, got it. Thanks!',
        'Thanks, talk soon.',
      ],
      [
        say('Yes, we publish open-source tools and self-hosted AI assistants at tools.example.com.'),
        say('Yes — you can deploy our self-hosted AI assistant from tools.example.com.'),
        say('Happy to help.'),
        say('Thank you, goodbye.'),
      ],
    );

    expect(run.memory[0]).toEqual([toolsText]);
    expect(run.memory[1]).toEqual([toolsText]);
    expect(run.memory[2]).toEqual([]);
    expect(run.memory[3]).not.toContain(toolsText);
    expect(run.replies[1]).toContain('tools.example.com');
    expect(run.verdicts).toEqual([]);
  });

  it('expires carry-over after two turns, clears it on unrelated topics, and respects may_respond', async () => {
    const a = await answering();
    await a.add({
      id: 'offer-open-tools',
      kind: 'offer',
      title: 'Open Tools and Assistant',
      body: 'Self-hosted AI assistants are at tools.example.com.',
      visibility: 'public',
    });

    const unrelated = await a.ask(
      ['Tell me about your open-source tools.', 'Do you sell tractors?', 'Can I get one?'],
      [say('They are at tools.example.com.'), say('No, we do not.'), say('I can take a message.')],
    );
    expect(unrelated.memory[0]?.[0]).toContain('tools.example.com');
    expect(unrelated.memory[1]).toEqual([]);
    expect(unrelated.memory[2]).toEqual([]);

    const expired = await a.ask(
      ['Tell me about your open-source tools.', 'Can I get one?', 'How does that work?', 'Could we use that too?'],
      [
        say('They are at tools.example.com.'),
        say('Yes, at tools.example.com.'),
        say('You self-host it from tools.example.com.'),
        say('I can note that for the team.'),
      ],
    );
    expect(expired.memory[0]?.[0]).toContain('tools.example.com');
    expect(expired.memory[1]?.[0]).toContain('tools.example.com');
    expect(expired.memory[2]?.[0]).toContain('tools.example.com');
    expect(expired.memory[3]).toEqual([]);

    await a.set({ may_respond: false });
    const disabled = await a.ask(
      ['Tell me about your open-source tools.', 'Can I get one?'],
      [say('I can take a message.'), say('I can note that.')],
    );
    expect(disabled.memory[0]).toEqual([]);
    expect(disabled.memory[1]).toEqual([]);
  });

  it('carries over overview queries and replaces stale prior topics on overview turns', async () => {
    const a = await answering();
    await a.add(
      {
        id: 'offer-audit',
        kind: 'offer',
        title: 'Audit Suite',
        body: 'Audit Suite at audit.example.com.',
        visibility: 'public',
      },
      {
        id: 'info-about',
        kind: 'info',
        title: 'About Northwind',
        body: 'Northwind builds software.',
        visibility: 'public',
      },
    );

    const overviewFirst = await a.ask(
      ['What do you do?', 'Can I get one?'],
      [say('Northwind builds software and offers Audit Suite.'), say('Yes, at audit.example.com.')],
    );
    expect(overviewFirst.memory[0]?.[0]).toContain('About Northwind');
    expect(overviewFirst.memory[1]).toEqual(overviewFirst.memory[0]);

    const fillerOverview = await a.ask(
      ['So what do you guys actually do?', 'Can I get one?'],
      [say('Northwind builds software and offers Audit Suite.'), say('Yes, at audit.example.com.')],
    );
    expect(fillerOverview.memory[0]?.[0]).toContain('About Northwind');
    expect(fillerOverview.memory[1]).toEqual(fillerOverview.memory[0]);

    const replaced = await a.ask(
      [
        'Tell me about Audit Suite.',
        'What do you do?',
        'Tell me more about it.',
        'How does that work?',
        'Could we use that too?',
      ],
      [
        say('Audit Suite at audit.example.com.'),
        say('Northwind builds software.'),
        say('We build software and offer audits.'),
        say('We start with a quick call.'),
        say('I can note that for the team.'),
      ],
    );
    expect(replaced.memory[0]?.[0]).toContain('Audit Suite');
    expect(replaced.memory[1]?.[0]).toContain('About Northwind');
    expect(replaced.memory[2]?.[0]).toContain('About Northwind');
    expect(replaced.memory[3]?.[0]).toContain('About Northwind');
    expect(replaced.memory[4]).toEqual([]);
  });
});
