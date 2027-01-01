// C4.8 (c4-channel-message-contract): what the other party writes is data, capped and stripped
// before the engine sees it, and its files are never opened.
import { afterEach, describe, expect, it } from 'vitest';
import { INBOUND_TEXT_CAP, TEXT_LINES } from '../../../src/channels/text/index.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Characters the runner strips: control characters, a bidi override and an isolate. */
const HIDDEN = ['\u0000', '\u0007', '\u001b', '\u202E', '\u2066', '\u200F'];
/** 9,000 characters with hidden characters spread through it. */
function longMessage(): string {
  const sentence = 'Please call me back about the project. ';
  let text = '';
  for (let i = 0; text.length < 9_000; i++) text += (i % 10 === 0 ? HIDDEN.join('') : '') + sentence;
  return text.slice(0, 9_000);
}

describe('C4.8 inbound text', () => {
  it('inbound text is capped data', async () => {
    const LONG = longMessage();
    expect(LONG.length).toBe(9_000);
    expect(INBOUND_TEXT_CAP).toBe(4_000);
    rig = await textRig();
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: LONG, attachments: 2 });

    // One turn: the text, cut at 4,000 characters, stripped, from the other party.
    expect(rig.model.requests).toHaveLength(1);
    const context = rig.model.requests[0]?.input.context ?? [];
    const party = context.filter((p) => p.origin === 'party');
    expect(party.map((p) => p.type)).toEqual(['text', 'text', 'text']);
    const [text, cut, files] = party.map((p) => (p.type === 'text' ? p.text : ''));
    expect(Array.from(text ?? '')).toHaveLength(4_000);
    for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
    expect(LONG.replace(/[\u0000\u0007\u001b\u202E\u2066\u200F]/g, '')).toContain(text);
    expect(cut).toBe('[The message was cut at 4000 characters.]');
    // The turn says there were two attachments, and nothing of them.
    expect(files).toBe('[2 attachments, not opened]');
    // Nothing the other party wrote is anything but a party part.
    for (const p of context.filter((p) => p.origin !== 'party')) {
      expect(p.type === 'text' ? p.text : '').not.toContain('Please call me back');
    }
    expect(JSON.stringify(rig.model.requests[0]?.input.rules)).not.toContain('Please call me back');

    // The adapter reports a count of attachments: no name, link or content exists to pass on.
    expect(rig.platform.reported[0]).toMatchObject({ type: 'message', attachments: 2 });
    expect(Object.keys(rig.platform.reported[0] ?? {}).sort()).toEqual(
      ['attachments', 'author', 'direct', 'messageRef', 'text', 'thread', 'type'].sort(),
    );

    // The reply, then the fixed line that files cannot be read here.
    const sent = rig.texts('D-alpha');
    expect(sent.at(-1)).toBe(TEXT_LINES.files);
    expect(TEXT_LINES.files).toMatch(/cannot read files/);

    // The cut is an event, and carries no text.
    const notes = rig.ofType('channel.note').filter((e) => e.data.note === 'inbound_cut');
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toContain('Please');
  });
});
