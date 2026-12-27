// The only way outside text reaches the screen (D41, D46-D48): the caller's words, a reply, an operator line,
// a summary or a translation. The text is a React text node, never markup, inside a marked block with a quiet
// label naming where it came from. Screens never render `untrusted` values any other way.
//
// PANT-3419: the mark stays, but it is quiet. Each block shows a plain label ("Caller", "Note") and tells a screen
// reader who said it ("Said by the caller"). Inside an `UntrustedCard` the card carries the one shield mark, so a
// card with five caller fields shows one mark, not five.
import { createContext, type ReactNode, useContext } from 'react';
import type { UntrustedText as UntrustedValue } from '../api/operations';
import { ShieldIcon } from './icons';

export type UntrustedSource = UntrustedValue['source'];

/** The visible label of each source, when a screen does not name the field. */
export const UNTRUSTED_LABELS: Record<UntrustedSource, string> = {
  party: 'Caller',
  assistant: 'Receptionist reply',
  operator: 'Operator line',
  summary: 'Summary',
  translation: 'Translation',
  brain: 'Background thought',
  companion_note: 'Inside note',
  carrier: 'Listed as',
};

/** What a screen reader hears for each source: who said it, so it is never taken as the app's own words. */
export const UNTRUSTED_SAID: Record<UntrustedSource, string> = {
  party: 'Said by the caller',
  assistant: 'Said by the receptionist',
  operator: 'Typed by an operator',
  summary: 'Written by the model from the conversation',
  translation: 'Translated by the model',
  brain: 'Written by the model',
  companion_note: 'Written by the model, for you only',
  carrier: "From the phone company's name listing, not proof of who is calling",
};

/** True inside a card that already shows the one mark for its outside text. */
const CardMark = createContext(false);

export interface UntrustedTextProps {
  text: string;
  source: UntrustedSource;
  truncated?: boolean;
  /** Names the field, e.g. "Note" or "Who asked". */
  label?: string | undefined;
  /** What a screen reader hears after the label when nobody said it on a call, e.g. "from your website"; empty for the label alone. */
  said?: string;
  /** The one-line form, for a header or a list row. */
  inline?: boolean;
  /** Running text inside an `UntrustedCard`: the card's mark is enough, so no box and no label. Marked as usual elsewhere. */
  bare?: boolean;
}

export function UntrustedText({
  text,
  source,
  truncated = false,
  label,
  said: own,
  inline = false,
  bare = false,
}: UntrustedTextProps) {
  const inCard = useContext(CardMark);
  const plain = bare && inCard;
  const name = label ?? UNTRUSTED_LABELS[source] ?? 'Outside text';
  const said = own ?? UNTRUSTED_SAID[source] ?? 'From outside';
  const spoken =
    said === '' ? (label ?? '') : label ? `${label}, ${said.charAt(0).toLowerCase()}${said.slice(1)}` : said;
  return (
    <span className={plain ? 'untrusted bare' : inline ? 'untrusted inline' : 'untrusted'} data-source={source}>
      {plain ? null : (
        <span className="tag" aria-hidden="true">
          {inCard ? null : <ShieldIcon />}
          {name}
        </span>
      )}
      {spoken === '' ? null : <span className="visually-hidden">{spoken}: </span>}
      {text}
      {truncated ? <span className="muted small"> (shortened)</span> : null}
    </span>
  );
}

export interface UntrustedCardProps {
  children: ReactNode;
  /** The one mark the card shows; the default fits a card built from what a caller or guest wrote. */
  mark?: string;
}

/** Shows one quiet mark for the outside text inside it; the fields keep their labels and their screen-reader words. */
export function UntrustedCard({ children, mark = 'From the caller' }: UntrustedCardProps) {
  return (
    <CardMark.Provider value={true}>
      <span className="untrusted-mark" aria-hidden="true">
        <ShieldIcon />
        {mark}
      </span>
      {children}
    </CardMark.Provider>
  );
}

/** The first text in an `untrusted` map, for events that carry one. */
export function firstUntrusted(untrusted: Record<string, UntrustedValue> | undefined): UntrustedValue | undefined {
  if (!untrusted) return undefined;
  for (const value of Object.values(untrusted)) {
    if (value && typeof value.text === 'string') return value;
  }
  return undefined;
}
