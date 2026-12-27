// PANT-3611: what a setup interview does not have to ask, and names put right while it goes on. What the install
// knows is written down as a guess, never as an answer; a typed note reaches the talk under way and is not undone.
import { afterEach, describe, expect, it } from 'vitest';
import { type Checklist, emptyChecklist, gapsOf, keyOf } from '../../src/intake/checklist.js';
import { draftsOf } from '../../src/intake/draft.js';
import { infer, saysAlone, seed } from '../../src/intake/known.js';
import { learnSpelling, respell, spelled } from '../../src/intake/spelling.js';
import { takeTyped } from '../../src/intake/typed.js';
import type { Slug } from '../../src/store/slug.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

const known = (value: string) => ({ state: 'known' as const, value, quote: value });
const open = (list: Checklist) => gapsOf(list).map(keyOf);

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('what is known before the first question', () => {
  it('takes the company, what it does and its hours from the checked website, as guesses', () => {
    const list = emptyChecklist();
    seed(list, {
      company: 'Example Studio',
      names: ['Emily'],
      facts: [
        { kind: 'fact', title: 'What does Example Studio do?', body: 'It repairs bicycles.' },
        { kind: 'offer', title: 'Tune-up', body: 'A basic tune-up.' },
        { kind: 'fact', title: 'Opening hours', body: 'Tuesday to Saturday, 10 to 6.' },
      ],
    });
    expect(list.company).toMatchObject({
      company_name: { state: 'assumed', value: 'Example Studio' },
      business: { state: 'assumed', value: 'It repairs bicycles.' },
      hours: { state: 'assumed', value: 'Tuesday to Saturday, 10 to 6.' },
      may_say: { state: 'assumed' },
    });
    for (const item of ['company_name', 'business', 'hours', 'may_say']) expect(open(list)).not.toContain(item);
    expect(open(list)).toContain('callers');
    expect(list.known?.names).toEqual(['Example Studio', 'Emily']);
  });

  it('names the company on the card, though nobody was asked for it', () => {
    const list = emptyChecklist();
    seed(list, { company: 'Example Studio', facts: [], names: [] });
    list.receptionists = [{ id: 'r1', label: 'Front desk', items: { purpose: known('takes messages') } }];
    expect(draftsOf(list)[0]?.setup.answers.brand).toBe('Example Studio');
  });

  it('asks everything on an install that knows nothing', () => {
    const list = emptyChecklist();
    seed(list, { facts: [], names: [] });
    expect(open(list)).toEqual(open(emptyChecklist()));
  });
});

describe('what follows from an answer', () => {
  it.each([
    ["It's just me.", true],
    ['I am the only person at the company.', true],
    ['It is me who takes the calls.', false],
    ['I am not the only one here.', false],
    ['Am I the only one who does this?', false],
  ])('%s', (said, alone) => expect(saysAlone(said)).toBe(alone));

  it('does not ask who is inside, or who takes the calls, of somebody who works alone', () => {
    const list = emptyChecklist();
    infer(list, true);
    expect(open(list)).not.toContain('people');
    expect(open(list)).not.toContain('hand_over_to');
    expect(list.company.people?.state).toBe('assumed');
  });

  it.each([
    ['takes a message or books a call with me', 'hold'],
    ['schedules appointments for customers', 'hold'],
    ['answers questions and never books meetings', undefined],
    ['tells callers how their repair is going', undefined],
  ])('takes from its job that it books, each time waiting for a person: %s', (purpose, booking) => {
    const list = emptyChecklist();
    list.receptionists = [{ id: 'r1', label: 'Front desk', items: { purpose: known(purpose) } }];
    infer(list, false);
    expect(list.company.booking?.choice).toBe(booking);
  });

  it('takes who each receptionist is for from its job, and asks when the job does not say', () => {
    const list = emptyChecklist();
    list.receptionists = [
      { id: 'r1', label: 'Front desk', items: { purpose: known('answers incoming calls from customers') } },
      { id: 'r2', label: 'Team helper', items: { purpose: known('an internal helper for my team') } },
      { id: 'r3', label: 'Third', items: { purpose: known('takes notes') } },
    ];
    infer(list, false);
    const levels = list.receptionists.map(({ items }) => items.levels?.choice);
    expect(levels).toEqual(['outside', 'inside', undefined]);
    expect(open(list)).toContain('levels@r3');
  });
});

describe('a name heard wrong', () => {
  it('is put right in every note once it was corrected, and other words stay', () => {
    const list = emptyChecklist();
    list.company = { business: known('Exampel Studio repairs bicycles'), hand_over_to: known('Rily') };
    learnSpelling(list, 'Exampel Studio', 'Example Studio');
    learnSpelling(list, 'Rily', 'Riley');
    respell(list);
    expect(list.company.business?.value).toBe('Example Studio repairs bicycles');
    expect(list.company.hand_over_to?.value).toBe('Riley');
    expect(spelled(list, 'Call rily at Exampel')).toBe('Call Riley at Example');
  });

  it('learns nothing from another answer', () => {
    const list = emptyChecklist();
    learnSpelling(list, 'Steve', 'Steven');
    learnSpelling(list, 'We repair bicycles', 'We sell flowers');
    learnSpelling(list, 'Riley', 'Morgan');
    expect(list.respelled).toEqual({});
  });
});

describe('a note typed while the talk goes on', () => {
  it('is taken once, in order, and counts as agreed to', () => {
    const list = emptyChecklist();
    list.company = { company_name: known('Exampel Studio'), business: known('Exampel Studio repairs bicycles') };
    const typed = [{ n: 1, item: 'company_name' as const, about: 'company', value: 'Example Studio' }];
    takeTyped(list, typed);
    expect(list.company.business?.value).toBe('Example Studio repairs bicycles');
    list.company.company_name = known('Example Studio Ltd');
    takeTyped(list, typed);
    expect(list.company.company_name.value).toBe('Example Studio Ltd');
  });

  it('is not written back by the talk, which still holds the old word', async () => {
    install = fakeInstall();
    expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
    const intakes = await install.services.intakes?.(install.home, SLUG as Slug);
    if (intakes === undefined) throw new Error('setup interviews are not available');
    const { checklist } = await intakes.begin('first-interview', 'ct-example');
    checklist.company = { company_name: known('Exampel Studio') };
    await intakes.save('first-interview', checklist, false);

    const note = ['intake', 'note', SLUG, 'first-interview', 'company_name'];
    expect((await install.run([...note, 'Example Studio'])).err).toBe('');
    // The talk writes after its next turn, from what it holds in memory.
    checklist.company.business = known('Exampel Studio repairs bicycles');
    await intakes.save('first-interview', checklist, false);
    const shown = JSON.parse((await install.run(['intake', 'show', SLUG, 'first-interview', '--json'])).out);
    // The quote stays what was heard; what the note says is right.
    expect(shown.answers.map(({ value }: { value: string }) => value)).toEqual([
      'Example Studio',
      'Example Studio repairs bicycles',
    ]);

    const none = await install.run([...note.slice(0, 4), 'purpose', 'x', '--about', 'r7']);
    expect(none.out).toBe('');
    expect(none.err).toContain('no such note');
  });
});
