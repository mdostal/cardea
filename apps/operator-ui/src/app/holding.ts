// What a new page load would take away (s51-swap): a talk that is going on, or words not sent yet. Changing the
// company loads the page anew, so it asks first when there is something. The words are never read here, only whether a
// box in the page holds something else than when the person came to it.
import { useEffect } from 'react';

export type Held = 'talk' | 'words';

const talks = new Set<symbol>();
/** The text boxes somebody typed or spoke into, with what stood there before. */
const written = new Map<Field, string>();
const before = new WeakMap<Element, string>();

type Field = HTMLInputElement | HTMLTextAreaElement;
const NO_TEXT = /^(?:search|checkbox|radio|range|color|file|button|submit|reset|hidden)$/;

function isField(target: unknown): target is Field {
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NO_TEXT.test(target.type));
}

/** While `on`, this page holds a talk: with an assistant, or a call the person took over. */
export function useTalking(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const talk = Symbol('talk');
    talks.add(talk);
    return () => {
      talks.delete(talk);
    };
  }, [on]);
}

/** Words put into a box by speaking, which the browser does not report as typed. */
export function spokenInto(near: Element | null): void {
  for (const field of near?.closest('form, fieldset, section, main')?.querySelectorAll('textarea') ?? [])
    if (!written.has(field)) written.set(field, before.get(field) ?? '');
}

/** Follows what is typed; returns how to stop. */
export function watchWriting(doc: Document = document): () => void {
  const came = ({ target }: Event) => {
    if (isField(target) && !before.has(target)) before.set(target, target.value);
  };
  const typed = ({ target }: Event) => {
    if (isField(target)) written.set(target, before.get(target) ?? '');
  };
  // What was sent is no longer half written.
  const sent = ({ target }: Event) => {
    for (const field of written.keys())
      if (target instanceof Element && target.contains(field)) {
        written.delete(field);
        before.delete(field);
      }
  };
  doc.addEventListener('focusin', came);
  doc.addEventListener('input', typed);
  doc.addEventListener('submit', sent);
  return () => {
    doc.removeEventListener('focusin', came);
    doc.removeEventListener('input', typed);
    doc.removeEventListener('submit', sent);
    written.clear();
  };
}

export function held(): Held | null {
  if (talks.size > 0) return 'talk';
  for (const [field, first] of written) {
    if (!field.isConnected) written.delete(field);
    else if (field.value.trim() !== '' && field.value !== first) return 'words';
  }
  return null;
}
