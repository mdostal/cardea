// The only way outside text reaches the screen (D41): the caller's words, a reply, an operator line,
// a summary or a translation. The text is a React text node, never markup, inside the dashed block
// with a label naming where it came from. Screens never render `untrusted` values any other way.
import type { UntrustedText as UntrustedValue } from '../api/operations';
import { ShieldIcon } from './icons';

export type UntrustedSource = UntrustedValue['source'];

export const UNTRUSTED_LABELS: Record<UntrustedSource, string> = {
  party: 'Caller, untrusted data',
  assistant: 'Receptionist reply, untrusted data',
  operator: 'Operator line, untrusted data',
  summary: 'Summary, untrusted data',
  translation: 'Translation, untrusted data',
  brain: 'Background thought, untrusted data',
};

export interface UntrustedTextProps {
  text: string;
  source: UntrustedSource;
  truncated?: boolean;
  /** Overrides the label, e.g. "Caller's words, untrusted data" in the call list. */
  label?: string;
  /** The one-line form, for a header or a list row. */
  inline?: boolean;
}

export function UntrustedText({ text, source, truncated = false, label, inline = false }: UntrustedTextProps) {
  const name = label ?? UNTRUSTED_LABELS[source] ?? 'Outside text, untrusted data';
  return (
    <span className={inline ? 'untrusted inline' : 'untrusted'} data-source={source}>
      <span className="tag">
        <ShieldIcon />
        {name}
      </span>
      {text}
      {truncated ? <span className="muted small"> (shortened)</span> : null}
    </span>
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
