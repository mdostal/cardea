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

export function SearchIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinecap="round">
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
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

/** Opens a page of its own, outside this one. */
export function OutIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      {...stroke}
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6.5 3.5H3v9.5h9.5V9.5M9 2.5h4.5V7M13.5 2.5L7.5 8.5" />
    </svg>
  );
}

/** A message that was left. */
export function MessageIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeWidth={1.75} strokeLinejoin="round">
      <path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z" />
    </svg>
  );
}

/** A call that reached nobody. */
export function MissedIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3l9.5 9.5M12.5 7v5.5H7" />
    </svg>
  );
}

/** It ended, and nothing more is to be said of it. */
export function EndedIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" {...stroke} strokeLinecap="round">
      <path d="M4 8h8" />
    </svg>
  );
}

/** The menu's icons (PANT-3612): one drawing per entry, on a 20 by 20 grid. The word beside it carries the meaning. */
const MENU_ICONS = {
  insights: <path d="M4 17v-6M10 17V4M16 17V8" />,
  home: <path d="M3 9l7-6 7 6v7.5a.5.5 0 01-.5.5H12v-5H8v5H3.5a.5.5 0 01-.5-.5z" />,
  talk: (
    <>
      <rect x="7.5" y="2.5" width="5" height="9" rx="2.5" />
      <path d="M4.5 9.5a5.5 5.5 0 0011 0M10 15v2.5" />
    </>
  ),
  calls: (
    <>
      <path d="M3 4.5h10v7H7l-2.5 2.5v-2.5H3z" />
      <path d="M15.5 8H17v7h-1.5v2L13 15H9.5" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4.5" width="14" height="12.5" rx="1.5" />
      <path d="M3 8.5h14M7 2.5v3.5M13 2.5v3.5" />
    </>
  ),
  meetings: (
    <>
      <rect x="3" y="3.5" width="14" height="13.5" rx="1.5" />
      <path d="M6.5 8h7M6.5 11h7M6.5 14h4" />
    </>
  ),
  contacts: (
    <>
      <circle cx="10" cy="6.5" r="3.25" />
      <path d="M3.5 17a6.5 6.5 0 0113 0" />
    </>
  ),
  knowledge: <path d="M10 5.5C8.5 4 6 3.5 3 3.5v12c3 0 5.5.5 7 2 1.5-1.5 4-2 7-2v-12c-3 0-5.5.5-7 2zm0 0v12" />,
  roles: (
    <>
      <path d="M4 16.5V9a6 6 0 0112 0v7.5" />
      <path d="M7.5 10v3M10 8.5v6M12.5 10v3" />
    </>
  ),
  numbers: <path d="M5 3h2.5l1.5 4-2 1.5a9 9 0 004.5 4.5l1.5-2 4 1.5V15a2 2 0 01-2 2A12.5 12.5 0 013 5a2 2 0 012-2z" />,
  settings: (
    <>
      <path d="M3 6h7M14 6h3M3 14h3M10 14h7" />
      <circle cx="12" cy="6" r="2" />
      <circle cx="8" cy="14" r="2" />
    </>
  ),
  more: <path d="M4.5 10h.01M10 10h.01M15.5 10h.01" strokeWidth={2.5} />,
} as const;

export type MenuIconName = keyof typeof MENU_ICONS;

export function MenuIcon({ name }: { name: MenuIconName }) {
  return (
    <svg
      className="menu-icon"
      aria-hidden="true"
      viewBox="0 0 20 20"
      {...stroke}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {MENU_ICONS[name]}
    </svg>
  );
}
