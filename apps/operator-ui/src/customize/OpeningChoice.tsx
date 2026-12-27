// The first words on a call, chosen before the receptionist is there (PANT-3609, D136): on the setup pages and on the
// cards of a setup interview. The ready lines are those of the Customize page; an empty value is the first of them.
// Saved lines are heard, changed and made to say "automated" on Customize.
import { useId, useState } from 'react';
import { heard, LINE_MAX, readyLines } from './FirstWordsPart';

export interface OpeningChoiceProps {
  /** The line chosen, with {name} and {answers_for} left in it; empty for the usual one. */
  value: string;
  name: string;
  company: string;
  /** A role for the team opens with an offer of help. */
  inside?: boolean;
  onChange(line: string): void;
}

export function OpeningChoice({ value, name, company, inside = false, onChange }: OpeningChoiceProps) {
  const base = useId();
  const ready = readyLines('calls', inside);
  const [first = ''] = ready;
  // Held here as well: a card of an interview comes back from the server only after the choice was made.
  const [line, setLine] = useState(value || first);
  const [own, setOwn] = useState(ready.includes(line) ? '' : line);
  const [typing, setTyping] = useState(!ready.includes(line));
  const pick = (one: string) => {
    setTyping(false);
    setLine(one);
    onChange(one === first ? '' : one);
  };
  const said = (text: string) => heard(text, name.trim() || 'your receptionist', company.trim() || 'your company');
  return (
    <fieldset className="opening-choice">
      <legend>What it says first</legend>
      {ready.map((one) => (
        <label className="choice" key={one}>
          <input type="radio" name={`${base}-line`} checked={!typing && line === one} onChange={() => pick(one)} />
          <span>{said(one)}</span>
        </label>
      ))}
      <label className="choice">
        <input type="radio" name={`${base}-line`} checked={typing} onChange={() => setTyping(true)} />
        <span>My own words</span>
      </label>
      {typing ? (
        <textarea
          className="field"
          aria-label="Your own first words"
          rows={2}
          maxLength={LINE_MAX}
          value={own}
          placeholder={said(first)}
          onChange={(event) => setOwn(event.target.value)}
          onBlur={() => onChange(own.replace(/\s+/g, ' ').trim())}
        />
      ) : null}
    </fieldset>
  );
}
