// The first real call (30 December): the message said "Callback number: not said" beside the number it came from, and
// the summary took the product's name, heard wrong, for the caller's company.
import { describe, expect, it } from 'vitest';
import { finishCall } from '../../src/calls/finish.js';
import { withoutNoNumber } from '../../src/calls/message.js';
import { summarise } from '../../src/calls/summary.js';
import { leftBehindBy, wayBackFrom } from '../../src/channels/host.js';
import { isOwnName, ownNames } from '../../src/screening/own-names.js';
import { endedConversation, fakeLlm, finishDeps } from './support.js';

const FROM = '+12125550100';

describe('a text that says there is no number', () => {
  it.each([
    ['Wants help with a new project. Callback number: not said.', 'Wants help with a new project.'],
    ['Callback number: not said; wants a new website.', 'wants a new website.'],
    ['They want a website. No phone number was given.', 'They want a website.'],
    [
      'They want a website. The caller did not leave a callback number. It is for spring.',
      'They want a website. It is for spring.',
    ],
    ['Phone number not provided. Contact details unknown.', ''],
  ])('loses that part: %s', (text, left) => expect(withoutNoNumber(text)).toBe(left));
  it.each([
    'They want a phone number for every branch.',
    'The caller says their site has no phone number on it.',
    'Write to riley@example.com. The budget was not said.',
  ])('keeps: %s', (text) => expect(withoutNoNumber(text)).toBe(text));
});

describe('what a caller leaves', () => {
  const left = (from: string | null, said = ['I have a new project.']) =>
    leftBehindBy({
      message: { note: 'Wants a website. Callback number: not said.' },
      said,
      facts: {},
      confirmed: true,
      how: { by: 'caller_hung_up' },
      from,
    });
  it('has the number the call came from and does not say there is none', () => {
    const { message, lineNumber } = wayBackFrom(FROM, () => [])(left(FROM) ?? {});
    expect(message.callbackNumber).toBe(FROM);
    expect(lineNumber).toBe(true);
    expect(message.note).toBe('Wants a website. They hung up after saying: I have a new project.');
  });
  it('says so when the number was withheld, and leaves their own words alone', () => {
    expect(left(null)?.note).toContain('Callback number: not said.');
    expect(left(FROM, ['You have no callback number for me.'])?.note).toContain('You have no callback number for me.');
  });
});

it('the summary of a message with a number does not say there is none', async () => {
  const deps = finishDeps({
    summary: { llm: fakeLlm({ summary: 'The caller wants a website. No callback number was given.' }) },
    withWayBack: wayBackFrom(FROM, () => []),
  });
  await finishCall(
    deps,
    endedConversation(
      { action: { type: 'take_message', message: { note: 'A website.' } }, cause: 'decision' },
      { history: [{ role: 'party', text: 'A website, please.' }] },
    ),
    { by: 'engine' },
  );
  expect(deps.sink.entries[0]?.message?.summary).toBe('The caller wants a website.');
  expect(deps.sink.entries[0]?.message?.callbackNumber).toBe(FROM);
});

describe('names of our own side', () => {
  it('are told to the summary as data', async () => {
    const llm = fakeLlm({ summary: 'A call.' });
    await summarise(
      { llm, ourNames: ['Cardea', 'Juniper'] },
      { history: [{ role: 'party', text: 'Is this Cartia?' }] },
    );
    const part = llm.requests[0]?.input.context[0];
    expect(part).toMatchObject({ origin: 'system_notice', text: expect.stringContaining('Cardea, Juniper') });
    expect(llm.requests[0]?.input.rules.text).not.toContain('Juniper');
  });
  it.each(['Cartia', 'cardea', 'Cardia', 'Juniper'])('%s is ours', (heard) =>
    expect(isOwnName(heard, ownNames('Juniper'))).toBe(true),
  );
  it.each(['Carter', 'Cadence Works', 'June', 'Example Bakery', ''])('%s is not', (heard) =>
    expect(isOwnName(heard, ownNames('Juniper'))).toBe(false),
  );
});
