// s48-language-once: in a meeting code alone says which languages it speaks, and what it cannot read is taken out
// of a line before the model sees it. The rules a call has are not touched. Invented sentences and names.
import type { ConversationOutcome, Turn } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { asksWhichLanguage, readableOf, saysLanguage } from '../../src/meetings/behaviour/languages.js';
import { meetingLanguagesAnswer, meetingLanguagesLine } from '../../src/meetings/behaviour/lines.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { meetingClock } from './rig.js';

const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
const GREEK = 'Καλημέρα, θα ήθελα να αφήσω ένα μήνυμα.';

async function meeting(
  reply: string,
  opts: {
    languages?: readonly string[] | 'any';
    listen?: 'conversation' | 'addressed';
    interview?: boolean;
    outcome?: ConversationOutcome;
  } = {},
) {
  const { listen = 'conversation', outcome, ...deps } = opts;
  const behaviour = createMeetingBehaviour({
    clock: meetingClock(),
    names: { receptionistName: 'Robin Desk', answersFor: 'Studio' },
    listen,
    ...deps,
  });
  const scripted = createScriptedConversation(
    () => ({ say: reply, ...(outcome === undefined ? {} : { outcome }) }),
    'language-once',
  );
  const notes: (string | undefined)[] = [];
  const conversation = await behaviour
    .wrap({
      begin: async () => ({
        ...scripted,
        openingLine: 'This is the AI desk.',
        noteInterrupted: (text: string) => void notes.push(text),
      }),
    })
    .begin({ channelSessionRef: 'fixture', contact });
  return {
    /** What the model was given, turn by turn. */
    given: () => scripted.turns.map((turn) => turn.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ')),
    notes,
    async say(text: string, confidence?: number): Promise<string[]> {
      const turn: Turn = {
        sessionId: conversation.sessionId,
        contact,
        modality: 'text',
        parts: [{ type: 'text', text, origin: 'party' }],
        ...(confidence === undefined ? {} : { confidence }),
      };
      const said: string[] = [];
      for await (const event of conversation.handler(turn, new AbortController().signal)) {
        if (event.type === 'reply') said.push(event.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
      }
      return said;
    },
  };
}

describe('a line with letters it cannot read (s48-language-once)', () => {
  it('gives the model the readable words only, and says nothing about languages', async () => {
    const m = await meeting('The green one is better.');
    expect(await m.say('Привет ну вот Which of the two colours is better? да')).toEqual(['The green one is better.']);
    // Also when most of the letters are of the other script, also twice, also when the transcriber is sure.
    const mostly = 'Здравствуйте пожалуйста подождите please send the drawings здравствуйте';
    expect(await m.say(mostly)).toEqual(['The green one is better.']);
    expect(await m.say(mostly, 0.95)).toEqual(['The green one is better.']);
    expect(m.given()).toEqual([
      'Which of the two colours is better?',
      'please send the drawings',
      'please send the drawings',
    ]);
  });

  it('with fewer than three readable words it is what it was: noise, then a person', async () => {
    const m = await meeting('I will pass that on.');
    expect(await m.say(`${GREEK} Example Studio`)).toEqual([]);
    expect(await m.say(`${GREEK} Example Studio`)).toEqual([meetingLanguagesLine(['English'], 'Studio')]);
    expect(m.given()).toEqual([]);
  });

  it('takes out nothing it can read', () => {
    const kept = (text: string, languages: readonly string[] | 'any' = ['en']) =>
      expect(readableOf(text, languages)).toBe(text);
    kept('Chloé said, "the façade is 40 m² – fine", didn’t she?');
    kept('We meet on Hawaiʻi street at nine.');
    kept('Привет which of the two is better?', ['en', 'ru']);
    kept('Привет which of the two is better?', 'any');
    // A language whose script it does not know could be written in any.
    kept('გამარჯობა which of the two is better?', ['en', 'ka']);
    kept(GREEK);
  });

  it('leaves whole words, and the mark at the end', () => {
    expect(readableOf('Can you send it to me 今日は?', ['en'])).toBe('Can you send it to me?');
    expect(readableOf('नमस्ते, we start at 9:30, не так ли. Bring the ladder', ['en'])).toBe(
      'we start at 9:30. Bring the ladder',
    );
    // A word with a letter of another script in it is not half a word.
    expect(readableOf('Please open the dоor now', ['en'])).toBe('Please open the now');
  });

  it('a setup interview is not touched', async () => {
    const m = await meeting('I only speak English. What is the studio called?', { interview: true });
    expect(await m.say('Привет the name is Example Studio')).toEqual([
      'I only speak English. What is the studio called?',
    ]);
    expect(m.given()).toEqual(['Привет the name is Example Studio']);
  });
});

describe('a sentence of the model about its language', () => {
  it('is not spoken; the rest of the reply is, and the history has only that', async () => {
    const m = await meeting('I only speak English. The hall is painted on Friday.');
    expect(await m.say('When do they paint the hall?')).toEqual(['The hall is painted on Friday.']);
    expect(m.notes).toEqual(['The hall is painted on Friday.']);
  });

  it('alone, nothing is said; at the end of a conversation neither', async () => {
    const m = await meeting('Sorry, I can only speak English.');
    expect(await m.say('The hall is painted on Friday.')).toEqual([]);
    const last = await meeting('Sorry, I can only speak English. I have your message.', {
      outcome: { action: { type: 'take_message', message: { note: 'The proofs are ready.' } } } as ConversationOutcome,
    });
    expect((await last.say('Tell them the proofs are ready.'))[0]).toBe('I have your message.');
  });

  it.each([
    'I only speak English.',
    'Sorry, I only speak English and German.',
    'I’m sorry, but I can only communicate in English at the moment.',
    'I speak French, German and English.',
    'I am only able to help you in English.',
    'Unfortunately, I don’t understand Spanish.',
    'I do not speak that language.',
    'I can’t speak other languages.',
    'I only speak one language.',
    'My only language is English.',
    'English is the only language I speak.',
    'As an assistant, I can respond only in English, so please bear with me.',
    'We only speak English here.',
    'I am an English-speaking assistant.',
  ])('knows %s', (sentence) => {
    expect(saysLanguage(sentence)).toBe(true);
  });

  it.each([
    'The English version is ready.',
    'I speak for the studio.',
    'I will speak to the English team tomorrow.',
    'I can send you the notes in English and German.',
    'Sam speaks German.',
    'We speak with the German supplier on Monday.',
    'I understand the English garden comes first.',
    'I understand that you only speak in the morning.',
    'Which language should the letter be in?',
    'I can help you polish the text.',
    'The studio answers mail in French, too.',
  ])('leaves %s', (sentence) => {
    expect(saysLanguage(sentence)).toBe(false);
  });
});

describe('asked which languages it speaks', () => {
  it('by name, code answers, not the model', async () => {
    const m = await meeting('I speak every language.', { listen: 'addressed', languages: ['en', 'de'] });
    expect(await m.say('Robin, which languages do you speak?')).toEqual(['I speak English and German.']);
    expect(await m.say('Robin Desk, can you speak Spanish?')).toEqual(['I speak English and German.']);
    expect(m.given()).toEqual([]);
  });

  it('not asked itself, it says nothing', async () => {
    const m = await meeting('I speak every language.', { listen: 'addressed' });
    expect(await m.say('Sam, which languages do you speak?')).toEqual([]);
    expect(await m.say('What does Sam speak at home?')).toEqual([]);
  });

  it('alone with one guest it answers without its name, as with any question', async () => {
    const m = await meeting('Sorry, I only speak English.');
    expect(await m.say('Do you speak German?')).toEqual(['I only speak English.']);
  });

  it('says what is so', () => {
    expect(meetingLanguagesAnswer(['English'])).toBe('I only speak English.');
    expect(meetingLanguagesAnswer(['English', 'German', 'French'])).toBe('I speak English, German and French.');
    expect(meetingLanguagesAnswer('any')).toBe('I speak English, and I try to answer you in your own language.');
  });

  it.each([
    'What languages do you speak?',
    'Hey Robin, what language can you understand?',
    'Do you also speak Spanish?',
    'Could you answer in German?',
    'Are you able to speak other languages?',
    'Does Robin speak French?',
    'Do you know any other languages?',
  ])('knows %s', (text) => {
    expect(asksWhichLanguage(text, 'Robin Desk')).toBe(true);
  });

  it.each([
    'Sam said you speak German.',
    'Can you speak to the German supplier?',
    'Do you know the English word for it?',
    'Which language do you want the letter in?',
    'Does Sam speak French?',
    'Do you understand?',
    'Can you speak up?',
  ])('leaves %s', (text) => {
    expect(asksWhichLanguage(text, 'Robin Desk')).toBe(false);
  });
});
