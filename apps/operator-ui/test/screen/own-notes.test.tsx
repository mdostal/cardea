// s24-own-notes, S24.20: the operator's own notes on the call screen. Two screens are open on one meeting; a
// stand-in server keeps the notes and, like the bus, sends every change to both screens as a `screen.note` event.
// A note added on one shows on the other within a second; pin, edit and delete follow the same way. Invented
// meetings and notes only.
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallResult } from '../../src/api/client';
import type { StreamEvent } from '../../src/api/events';
import type { OwnNoteRow } from '../../src/api/operations';
import { type Selection, SelectionProvider, ServicesProvider } from '../../src/app/services';
import { CallScreen } from '../../src/screen/CallScreen';
import { applyOwnNote, ordered, ownNoteEvent } from '../../src/screen/OwnNotes';
import { createFakeClient, defaultHandlers } from '../support/fake-client';
import { type FakeServices, fakeServices } from '../support/render';
import { MEETING, SCREEN_SLUG, shown } from '../support/screen';
import { mockViewport } from '../support/viewport';

const AT = '2026-01-01T10:05:00.000Z';
const operator = (text: string) => ({ text, source: 'operator' as const, truncated: false });

interface Kept {
  id: string;
  text: string;
  pinned: boolean;
}

/** The server's side: the notes, and every open screen's stream that a change goes to. */
function standIn() {
  const notes: Kept[] = [];
  const screens: FakeServices[] = [];
  let seq = 0;
  let made = 0;
  const row = (note: Kept): OwnNoteRow => ({ id: note.id, pinned: note.pinned, created_at: AT, edited_at: null });
  const tell = (note: Kept, change: 'added' | 'edited' | 'deleted' | 'pinned') => {
    seq += 1;
    const event: StreamEvent = {
      seq,
      type: 'screen.note',
      sessionId: '',
      meetingId: MEETING,
      at: AT,
      data: { noteId: note.id, change, pinned: note.pinned },
      untrusted: { text: operator(change === 'deleted' ? '' : note.text) },
    };
    for (const services of screens) act(() => services.stream.push(event));
  };
  const answer = (note: Kept): CallResult<{ note: OwnNoteRow; live: boolean }> => ({
    kind: 'done',
    data: { note: row(note), live: true },
    untrusted: { 'note.text': operator(note.text) },
  });
  const find = (id: string) => {
    const note = notes.find((one) => one.id === id);
    if (!note) throw new Error(`no note ${id}`);
    return note;
  };
  const handlers = () => ({
    ...defaultHandlers(),
    'screen.show': () =>
      shown(
        { own_notes: notes.map(row) },
        Object.fromEntries(notes.map((note, index) => [`own_notes[${index}].text`, operator(note.text)])),
      ),
    'screen.note.add': ({ text }: { text: string }) => {
      made += 1;
      const note = { id: `note_${made}`, text: text.trim(), pinned: false };
      notes.push(note);
      tell(note, 'added');
      return answer(note);
    },
    'screen.note.edit': ({ note: id, text }: { note: string; text: string }) => {
      const note = find(id);
      note.text = text.trim();
      tell(note, 'edited');
      return answer(note);
    },
    'screen.note.pin': ({ note: id, pinned }: { note: string; pinned?: boolean }) => {
      const note = find(id);
      note.pinned = pinned !== false;
      tell(note, 'pinned');
      return answer(note);
    },
    'screen.note.delete': ({ note: id }: { note: string }) => {
      const note = find(id);
      notes.splice(notes.indexOf(note), 1);
      tell(note, 'deleted');
      return { id, deleted: true as const, live: true };
    },
  });
  function open() {
    const fake = createFakeClient(handlers() as never);
    const services = fakeServices({ client: fake.client });
    screens.push(services);
    const selection: Selection = { slug: SCREEN_SLUG, select: () => {} };
    const view = render(
      <ServicesProvider services={services}>
        <SelectionProvider selection={selection}>
          <CallScreen slug={SCREEN_SLUG} id={MEETING} />
        </SelectionProvider>
      </ServicesProvider>,
    );
    const notesPanel = () => within(view.container).getByRole('region', { name: 'Notes' });
    return {
      fake,
      notesPanel,
      box: () => within(notesPanel()).getByRole('textbox', { name: 'Add a note' }),
      items: () =>
        within(notesPanel())
          .queryAllByRole('listitem')
          .map((li) => li.textContent ?? ''),
    };
  }
  return { notes, open };
}

const type = (box: HTMLElement, text: string) => {
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

describe('own notes on two open screens (S24.20)', () => {
  beforeEach(() => mockViewport(1920));
  afterEach(() => mockViewport(400));

  it('a note added on one screen shows on the other within a second, marked as yours', async () => {
    const server = standIn();
    const first = server.open();
    const second = server.open();
    await waitFor(() => expect(second.notesPanel().textContent).toContain('No quick notes yet'));

    const started = Date.now();
    type(first.box(), '  Ask about the pilot dates  ');
    await waitFor(() => expect(second.items().join(' ')).toContain('Ask about the pilot dates'), { timeout: 1000 });
    expect(Date.now() - started).toBeLessThan(1000);

    expect(first.items().join(' ')).toContain('Ask about the pilot dates');
    expect(first.box()).toHaveProperty('value', '');
    expect(first.fake.calls.find((call) => call.name === 'screen.note.add')?.input).toEqual({
      slug: SCREEN_SLUG,
      id: MEETING,
      text: 'Ask about the pilot dates',
    });
    // Marked as the operator's, as text.
    const item = within(second.notesPanel()).getByRole('listitem');
    expect(item.textContent).toContain('You');
    expect(item.querySelector('.untrusted')).not.toBeNull();
    // Each screen holds it once: the screen's own answer and the event say the same.
    expect(first.items()).toHaveLength(1);
    expect(second.items()).toHaveLength(1);
  });

  it('pin, edit and delete on one screen follow on the other', async () => {
    const server = standIn();
    const first = server.open();
    const second = server.open();
    await waitFor(() => expect(first.box()).toBeTruthy());
    type(first.box(), 'First point');
    await waitFor(() => expect(first.items()).toHaveLength(1));
    type(first.box(), 'Second point');
    await waitFor(() => expect(second.items()).toHaveLength(2));

    // Pinning the second puts it first on both screens.
    const pin = within(within(first.notesPanel()).getAllByRole('listitem')[1] as HTMLElement).getByRole('button', {
      name: 'Pin',
    });
    fireEvent.click(pin);
    await waitFor(() => expect(second.items()[0]).toContain('Second point'));
    expect(within(second.notesPanel()).getAllByRole('listitem')[0]?.getAttribute('data-pinned')).toBe('true');

    // Edit: Enter saves, and the other screen shows the new text.
    const firstItem = () => within(second.notesPanel()).getAllByRole('listitem')[1] as HTMLElement;
    fireEvent.click(within(firstItem()).getByRole('button', { name: 'Edit' }));
    const edit = within(second.notesPanel()).getByRole('textbox', { name: 'Edit the note' });
    fireEvent.change(edit, { target: { value: 'First point, changed' } });
    fireEvent.keyDown(edit, { key: 'Enter' });
    await waitFor(() => expect(first.items().join(' ')).toContain('First point, changed'));
    expect(server.notes.map((note) => note.text)).toEqual(['First point, changed', 'Second point']);

    // Delete on one, gone from both.
    const second0 = within(first.notesPanel()).getAllByRole('listitem')[0] as HTMLElement;
    fireEvent.click(within(second0).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(second.items().join(' ')).not.toContain('Second point'));
    expect(first.items()).toHaveLength(1);
    expect(server.notes).toHaveLength(1);
  });

  it('Escape leaves an edit without saving and without blanking the screen', async () => {
    const server = standIn();
    const first = server.open();
    await waitFor(() => expect(first.box()).toBeTruthy());
    type(first.box(), 'Keep this as it is');
    await waitFor(() => expect(first.items()).toHaveLength(1));
    fireEvent.click(within(first.notesPanel()).getByRole('button', { name: 'Edit' }));
    const edit = within(first.notesPanel()).getByRole('textbox', { name: 'Edit the note' });
    fireEvent.change(edit, { target: { value: 'Not saved' } });
    fireEvent.keyDown(edit, { key: 'Escape' });
    expect(first.items().join(' ')).toContain('Keep this as it is');
    expect(first.notesPanel().textContent).not.toContain('Hidden.');
    expect(server.notes[0]?.text).toBe('Keep this as it is');
  });

  it('a screen opened later starts from the notes screen.show gives', async () => {
    const server = standIn();
    const first = server.open();
    await waitFor(() => expect(first.box()).toBeTruthy());
    type(first.box(), 'Said before the second screen opened');
    await waitFor(() => expect(first.items()).toHaveLength(1));
    const later = server.open();
    await waitFor(() => expect(later.items().join(' ')).toContain('Said before the second screen opened'));
  });
});

describe('the own notes reducer', () => {
  const note = (id: string, text: string, pinned = false) => ({ id, text: operator(text), pinned });
  it('upserts in place, removes a deleted note, and puts pinned notes first', () => {
    let notes = applyOwnNote([], note('a', 'one'));
    notes = applyOwnNote(notes, note('b', 'two'));
    notes = applyOwnNote(notes, note('a', 'one, edited'));
    expect(notes.map((n) => n.text.text)).toEqual(['one, edited', 'two']);
    notes = applyOwnNote(notes, note('b', 'two', true));
    expect(ordered(notes).map((n) => n.id)).toEqual(['b', 'a']);
    expect(applyOwnNote(notes, { id: 'a', deleted: true }).map((n) => n.id)).toEqual(['b']);
  });

  it("ignores another meeting's note and other events", () => {
    const event: StreamEvent = {
      seq: 1,
      type: 'screen.note',
      sessionId: '',
      meetingId: 'mtg_other',
      at: AT,
      data: { noteId: 'x', change: 'added', pinned: false },
      untrusted: { text: operator('elsewhere') },
    };
    expect(ownNoteEvent(event, MEETING)).toBeUndefined();
    expect(ownNoteEvent({ ...event, meetingId: MEETING }, MEETING)).toEqual(note('x', 'elsewhere'));
    expect(ownNoteEvent({ ...event, type: 'companion.note', meetingId: MEETING }, MEETING)).toBeUndefined();
  });
});
