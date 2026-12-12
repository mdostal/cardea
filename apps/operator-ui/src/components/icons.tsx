// Icons from the approved samples (`.pHive/brand/tokens-preview.html`), drawn in `currentColor`.
// Every one is decorative: the text next to it carries the meaning.
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 2 } as const;

export function ShieldIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinejoin="round">
      <path d="M8 1.5l5.5 2v4c0 3.5-2.4 5.9-5.5 7-3.1-1.1-5.5-3.5-5.5-7v-4z" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.5l3.5 3.5L13 5" />
    </svg>
  );
}

export function PauseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeWidth={2.5} strokeLinecap="round">
      <path d="M5.5 3v10M10.5 3v10" />
    </svg>
  );
}

export function BlockedIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke}>
      <circle cx="8" cy="8" r="6" />
      <path d="M4 12l8-8" />
    </svg>
  );
}

export function InfoIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinecap="round">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.5v4M8 4.75v.01" />
    </svg>
  );
}
