// PANT-3314: a turn in another script is noise, or a person who speaks another language. Which it is follows
// from the languages the receptionist speaks and the transcriber's confidence, never the script alone.
import type { Turn } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createMeetingBehaviour } from '../../src/meetings/behaviour/behaviour.js';
import { hearingOf, meetingLanguages, scriptOf, scriptOfLanguage } from '../../src/meetings/behaviour/languages.js';
import { MEETING_UNCLEAR_LINE, meetingLanguagesLine } from '../../src/meetings/behaviour/lines.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { meetingClock } from './rig.js';

const contact = { contactId: 'meeting:test-contact', assurance: 'claimed' as const };
const RUSSIAN = 'Здравствуйте, я хотел бы оставить сообщение для студии.';
const GREEK = 'Καλημέρα, θα ήθελα να αφήσω ένα μήνυμα.';
const JAPANESE = 'こんにちは、スタジオに伝言をお願いしたいです。';
const HINDI = 'नमस्ते, मैं स्टूडियो के लिए एक संदेश छोड़ना चाहता हूँ।';

async function meeting(languages?: readonly string[] | 'any') {
  const behaviour = createMeetingBehaviour({
    clock: meetingClock(),
    names: { receptionistName: 'Desk', answersFor: 'Studio' },
    listen: 'conversation',
    ...(languages === undefined ? {} : { languages }),
  });
  let asked = 0;
  const scripted = createScriptedConversation(() => {
    asked += 1;
    return { say: 'I will pass that on.' };
  }, 'languages');
  const conversation = await behaviour
    .wrap({ begin: async () => ({ ...scripted, openingLine: 'This is the AI desk.' }) })
    .begin({ channelSessionRef: 'fixture', contact });
  return {
    asked: () => asked,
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

describe('what a turn in another script is (PANT-3314)', () => {
  it('tells the scripts of real sentences apart', () => {
    expect([RUSSIAN, GREEK, JAPANESE, HINDI].map(scriptOf)).toEqual(['cyrillic', 'greek', 'cjk', 'devanagari']);
    expect(scriptOfLanguage('pt-br')).toBe('latin');
    expect(scriptOfLanguage('ru')).toBe('cyrillic');
    expect(scriptOfLanguage('ka')).toBeUndefined();
  });

  it('takes its languages from the translation settings', () => {
    expect(meetingLanguages(undefined)).toEqual(['en']);
    expect(meetingLanguages({ translateReplies: false, callerLanguage: 'ru' })).toEqual(['en']);
    expect(meetingLanguages({ translateReplies: true, callerLanguage: 'ru' })).toEqual(['en', 'ru']);
    expect(meetingLanguages({ translateReplies: true, callerLanguage: 'auto' })).toBe('any');
  });

  it('decides by languages and confidence, not the script alone', () => {
    expect(hearingOf(RUSSIAN, ['en'])).toEqual({ kind: 'other', script: 'cyrillic', sure: false });
    expect(hearingOf(RUSSIAN, ['en'], 0.9)).toEqual({ kind: 'other', script: 'cyrillic', sure: true });
    expect(hearingOf(RUSSIAN, ['en', 'ru'])).toEqual({ kind: 'words' });
    expect(hearingOf(RUSSIAN, 'any')).toEqual({ kind: 'words' });
    // A language whose script it does not know could be written in any.
    expect(hearingOf(RUSSIAN, ['en', 'ka'])).toEqual({ kind: 'words' });
    expect(hearingOf('Could you take a message?', ['en'], 0.2)).toEqual({ kind: 'unclear' });
  });

  it('answers a sentence in a language it was set to speak', async () => {
    const m = await meeting(['en', 'ru']);
    expect(await m.say(RUSSIAN)).toEqual(['I will pass that on.']);
  });

  it('tells a person the transcriber is sure of which languages it speaks at once', async () => {
    const m = await meeting(['en', 'de']);
    expect(await m.say(GREEK, 0.92)).toEqual([meetingLanguagesLine(['English', 'German'], 'Studio')]);
    expect(meetingLanguagesLine(['English', 'German'], 'Studio')).toBe(
      'Sorry, I only speak English and German. I can take a message for Studio.',
    );
    // Then that person is answered.
    expect(await m.say(GREEK)).toEqual(['I will pass that on.']);
    expect(m.asked()).toBe(1);
  });

  it('a second sentence in the same other script is a person, not noise', async () => {
    const m = await meeting();
    expect(await m.say(HINDI)).toEqual([]);
    expect(await m.say(HINDI)).toEqual([meetingLanguagesLine(['English'], 'Studio')]);
    expect(m.asked()).toBe(0);
  });

  it('words the transcriber was not sure of are not answered, whatever the script', async () => {
    const m = await meeting();
    expect(await m.say('Pass the poster on.', 0.1)).toEqual([]);
    expect(await m.say('Pass the poster on.', 0.2)).toEqual([MEETING_UNCLEAR_LINE]);
    expect(m.asked()).toBe(0);
  });
});
