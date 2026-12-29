// PANT-2675: a message taken in a reply that still asks the caller something waits for the answer, once.
import { describe, expect, it } from 'vitest';
import { say, scriptedLlm, start, turn } from './support.js';

const MESSAGE = { type: 'take_message', message: {} } as const;

describe('a message taken while asking (PANT-2675)', () => {
  it('holds the first take_message whose reply asks a question, then ends on the next', async () => {
    const conversation = await start({
      llm: scriptedLlm([
        say('Happy to pass that on. What is the best number or email to reach you?', MESSAGE),
        say('Thanks, I have passed that on.', MESSAGE),
      ]),
    });
    const first = await turn(conversation, 'Hi, this is a caller with a question about a project.');
    expect(first.map((e) => e.type)).toEqual(['reply']);
    expect(conversation.outcome()).toBeUndefined();

    const second = await turn(conversation, 'Reach me at the office line.');
    expect(second.map((e) => e.type)).toEqual(['reply', 'end']);
    expect(conversation.outcome()).toEqual({ action: MESSAGE, cause: 'decision' });
  });

  it('never says goodbye to a caller it puts through (PANT-3738)', async () => {
    const forward = { type: 'forward', targetId: 'front-desk' } as const;
    const said = async (line: string) => {
      const conversation = await start({ llm: scriptedLlm([say(line, forward)]) });
      const events = await turn(conversation, 'I am calling about the workshop.');
      expect(conversation.outcome()?.action).toEqual(forward);
      return JSON.stringify(events[0]);
    };
    expect(await said('Could you hold on while I try the phone?')).toContain('One moment, please.');
    const kept = await said('I am trying the phone now. Could you hold on?');
    expect(kept).toContain('I am trying the phone now.');
    expect(kept).not.toMatch(/goodbye|hold on/i);
  });

  it('holds once only: a second question does not keep the call open', async () => {
    const conversation = await start({
      llm: scriptedLlm([say('Who is calling?', MESSAGE), say('And your number?', MESSAGE)]),
    });
    await turn(conversation, 'Hello');
    expect(conversation.outcome()).toBeUndefined();
    const second = await turn(conversation, 'A caller');
    expect(second[0]).toMatchObject({ reply: { parts: [{ text: 'Thank you for calling. Goodbye.' }] } });
    expect(second.at(-1)).toMatchObject({ type: 'end', reason: 'action:take_message' });
  });

  it('holds a reply that asks without a question mark', async () => {
    const conversation = await start({
      llm: scriptedLlm([
        say('Please tell me the best number to reach you.', MESSAGE),
        say('Thanks, I have passed that on.', MESSAGE),
      ]),
    });
    const first = await turn(conversation, 'I need help with a project.');
    expect(first.map((e) => e.type)).toEqual(['reply']);
    expect(conversation.outcome()).toBeUndefined();
    const second = await turn(conversation, 'The office line.');
    expect(second.at(-1)).toMatchObject({ type: 'end', reason: 'action:take_message' });
  });

  it('ends at once when the reply asks nothing', async () => {
    const conversation = await start({ llm: scriptedLlm([say('I have taken your message.', MESSAGE)]) });
    const events = await turn(conversation, 'Please tell them I called.');
    expect(events.at(-1)).toMatchObject({ type: 'end', reason: 'action:take_message' });
  });
});

it('waits for the answer before ending a no-fit call', async () => {
  const end = { type: 'end', reason: 'no_fit' } as const;
  const conversation = await start({
    llm: scriptedLlm([
      say('Which color should I mention, and where can we write to you?', end),
      say('Thanks for calling. Goodbye.', end),
    ]),
  });
  expect((await turn(conversation, 'I wondered if you paint kites.')).map((e) => e.type)).toEqual(['reply']);
  expect(conversation.outcome()).toBeUndefined();
  expect((await turn(conversation, 'Blue. Write to the kite club.')).at(-1)).toMatchObject({ type: 'end' });
});

it('keeps a complete statement before replacing the repeated question', async () => {
  const conversation = await start({
    llm: scriptedLlm([say('Who is calling?', MESSAGE), say('I have the note. What else should I add?', MESSAGE)]),
  });
  await turn(conversation, 'Please take a note.');
  const events = await turn(conversation, 'The kite club called.');
  expect(events[0]).toMatchObject({ reply: { parts: [{ text: 'I have the note. Goodbye.' }] } });
  expect(events.at(-1)?.type).toBe('end');
});
